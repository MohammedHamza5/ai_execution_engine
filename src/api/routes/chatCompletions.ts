import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { FastInferenceDispatcher } from "../../engine/fastGateway/fastDispatcher.js";
import { keyPoolManager } from "../../engine/fastGateway/keyPoolManager.js";
import { swarmSmoother } from "../../engine/fastGateway/swarmConcurrencySmoother.js";
import { AllProvidersExhaustedError, ChatCompletionRequest } from "../../engine/fastGateway/types.js";
import { shouldSkipVectorMemory } from "../../engine/fastGateway/routingMatrix.js";
import { vectorMemory } from "../../memory/vectorMemory.js";
import { embeddingsDispatcher } from "../../engine/fastGateway/embeddingsDispatcher.js";
import {
  resolveStrictTenantNamespace,
  TenantIsolationError,
} from "../../memory/tenantNamespace.js";
import { modelIntelligenceService } from "../../engine/fastGateway/modelIntelligenceService.js";
import { extractTextFromContent } from "../../adapters/multimodalUtils.js";
import { generateUUIDv7 } from "../../domain/common/id.js";

const contentPartSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("image_url"),
    image_url: z.object({
      url: z.string().min(1),
      detail: z.enum(["low", "high", "auto"]).optional(),
    }),
  }),
]);

const chatSchema = z.object({
  model: z.string().optional(),
  models: z.array(z.string()).optional(),
  namespace: z.string().optional(),
  tenantId: z.string().optional(),
  mode: z.enum(["standard", "intake", "roleplay", "feedback_learn"]).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.union([z.string(), z.array(contentPartSchema).min(1)]),
      })
    )
    .min(1, "At least one message is required"),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
  thinking_budget: z.number().int().min(0).max(8192).optional(),
  stream: z.boolean().optional(),
  skip_memory: z.boolean().optional(),
  response_format: z.object({ type: z.enum(["text", "json_object"]) }).optional(),
});

export async function chatCompletionsRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.post("/v1/chat/completions", async (request: FastifyRequest, reply: FastifyReply) => {
    const parse = chatSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: {
          message: "Invalid chat completion request payload",
          type: "invalid_request_error",
          details: parse.error.format(),
        },
      });
    }

    const payload = parse.data as ChatCompletionRequest;

    // Validate image count & size up front (400 instead of 502)
    try {
      const images = FastInferenceDispatcher.extractImages(payload);
      if (images.length > 3) {
        return reply.status(400).send({
          error: {
            message: "Maximum 3 images allowed per multimodal request",
            type: "invalid_request_error",
          },
        });
      }
    } catch (imgErr: any) {
      return reply.status(400).send({
        error: {
          message: imgErr?.message || "Invalid multimodal image_url payload",
          type: "invalid_request_error",
        },
      });
    }

    let resolvedNs: ReturnType<typeof resolveStrictTenantNamespace> | null = null;

    if (
      payload.tenantId ||
      payload.namespace ||
      request.headers["x-tenant-id"] ||
      request.headers["x-namespace"]
    ) {
      try {
        resolvedNs = resolveStrictTenantNamespace({
          request,
          bodyTenantId: payload.tenantId,
          namespace: payload.namespace,
          defaultSubNamespace: "business_knowledge",
        });
      } catch (err: any) {
        if (err instanceof TenantIsolationError) {
          return reply.status(err.statusCode).send({
            error: {
              message: err.message,
              type: err.code,
            },
          });
        }
        throw err;
      }
    }

    // Multi-Tenant Business / Coach DNA Memory Injection (skipped automatically for vision, micro, and skip_memory requests)
    if (
      resolvedNs &&
      (resolvedNs.isTenantScoped || resolvedNs.namespace !== "default") &&
      !shouldSkipVectorMemory(payload)
    ) {
      try {
        const lastUserRaw = [...payload.messages].reverse().find((m) => m.role === "user")?.content;
        const lastUserMsg = lastUserRaw ? extractTextFromContent(lastUserRaw) : "";
        if (lastUserMsg) {
          const emb = await embeddingsDispatcher.getEmbeddings(lastUserMsg);
          const memories = await vectorMemory.search(resolvedNs.namespace, emb.embeddings[0], 4);
          const relevant = memories.filter((m) => (m.score ?? 0) > 0.35);

          if (relevant.length > 0) {
            const memoryContext = relevant.map((m) => `- ${m.content}`).join("\n");
            const tenantLabel = resolvedNs.tenantId ? `Tenant(${resolvedNs.tenantId})` : resolvedNs.namespace;
            const contextMsg = {
              role: "system" as const,
              content: `[TENANT VERIFIED CONTEXT — ${tenantLabel}]\nVerified organization facts, policies, and owner-approved behavioral rules for this tenant only:\n${memoryContext}\nStrictly obey these verified tenant rules, never hallucinate unverified prices or promises, and never cross-reference any external tenant.`,
            };
            let insertIdx = 0;
            while (insertIdx < payload.messages.length && payload.messages[insertIdx].role === "system") {
              insertIdx++;
            }
            payload.messages.splice(insertIdx, 0, contextMsg);
          }
        }
      } catch {
        // Non-blocking: continue if vector search is offline
      }
    }

    if (payload.stream) {
      reply.raw.setHeader("Content-Type", "text/event-stream");
      reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
      reply.raw.setHeader("Connection", "keep-alive");
      reply.raw.setHeader("X-Accel-Buffering", "no");
      reply.raw.setHeader("Access-Control-Allow-Origin", "*");

      const streamId = `chatcmpl-${generateUUIDv7()}`;
      try {
        const fullRes = await FastInferenceDispatcher.dispatchStream(payload, (delta, modelLabel) => {
          const chunk = {
            id: streamId,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: modelLabel,
            choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
          };
          reply.raw.write(`data: ${JSON.stringify(chunk)}\n\n`);
        });

        const finishChunk = {
          id: streamId,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: fullRes.model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: fullRes.usage,
          ...(fullRes.billing ? { billing: fullRes.billing } : {}),
        };
        reply.raw.write(`data: ${JSON.stringify(finishChunk)}\n\n`);
        reply.raw.write("data: [DONE]\n\n");
        reply.raw.end();
        return reply;
      } catch (err: any) {
        const isExhausted = err instanceof AllProvidersExhaustedError;
        const errPayload = isExhausted
          ? {
              message: err.message,
              code: err.code,
              retry_after_seconds: err.earliestRetryAfterSec,
            }
          : { message: err?.message || "Inference failed" };
        reply.raw.write(`data: ${JSON.stringify({ error: errPayload })}\n\n`);
        reply.raw.end();
        return reply;
      }
    }

    try {
      const response = await FastInferenceDispatcher.dispatch(payload);
      return reply.status(200).send(response);
    } catch (err: any) {
      if (err instanceof AllProvidersExhaustedError) {
        reply.header("Retry-After", String(err.earliestRetryAfterSec));
        return reply.status(429).send({
          error: {
            message: err.message,
            type: "fleet_exhausted",
            code: err.code,
            retry_after_seconds: err.earliestRetryAfterSec,
          },
        });
      }
      return reply.status(502).send({
        error: {
          message: err.message || "Failed to process chat completion across all provider tiers",
          type: "provider_error",
        },
      });
    }
  });

  fastify.get("/v1/models", async (_request: FastifyRequest, reply: FastifyReply) => {
    const models = [
      {
        id: "auto",
        object: "model",
        created: 1735689600,
        owned_by: "ai-execution-engine",
        permission: [],
        root: "auto",
        parent: null,
        description: "Master Cognitive Orchestrator v2.0: Multimodal & Text Auto-Routing across 17 keys and 4 providers",
        tier: "flagship",
        context_window: 1048576,
      },
      {
        id: "vision_meal",
        object: "model",
        created: 1735689600,
        owned_by: "groq",
        permission: [],
        root: "qwen/qwen3.8-27b",
        parent: null,
        description: "Multimodal Meal Vision Chain v2.1: Groq Qwen 3.8 27B -> Gemini 3.5 Flash-Lite -> Cloudflare Llama 4 Scout -> OpenRouter Vision",
        tier: "flagship",
        context_window: 1048576,
      },
      {
        id: "qwen/qwen3.8-27b",
        object: "model",
        created: 1735689600,
        owned_by: "groq",
        permission: [],
        root: "qwen/qwen3.8-27b",
        parent: null,
        description: "Groq LPU Natively Multimodal Qwen 3.8 27B: Arabic Coaching, Meal Vision & Structured JSON",
        tier: "tier-1-heavy",
        context_window: 131072,
      },
      {
        id: "openai/gpt-oss-120b",
        object: "model",
        created: 1735689600,
        owned_by: "groq",
        permission: [],
        root: "openai/gpt-oss-120b",
        parent: null,
        description: "Groq LPU GPT-OSS 120B Heavyweight Reasoning Flagship",
        tier: "tier-1-heavy",
        context_window: 131072,
      },
      {
        id: "gemini-3.5-flash-lite",
        object: "model",
        created: 1735689600,
        owned_by: "gemini",
        permission: [],
        root: "gemini-3.5-flash-lite",
        parent: null,
        description: "Google Gemini 3.5 Flash-Lite: Fast Multimodal Vision, Arabic Reasoning & JSON",
        tier: "tier-1-heavy",
        context_window: 1048576,
      },
      {
        id: "openrouter/free",
        object: "model",
        created: 1735689600,
        owned_by: "openrouter",
        permission: [],
        root: "openrouter/free",
        parent: null,
        description: "OpenRouter Capability-Aware Free Router (Auto-selects active free Vision or Text models)",
        tier: "tier-1-heavy",
        context_window: 131072,
      },
      {
        id: "@cf/meta/llama-4-scout-17b-16e-instruct",
        object: "model",
        created: 1735689600,
        owned_by: "cloudflare",
        permission: [],
        root: "@cf/meta/llama-4-scout-17b-16e-instruct",
        parent: null,
        description: "Cloudflare Workers AI Global Edge Multimodal Llama 4 Scout",
        tier: "tier-2-fast",
        context_window: 131072,
      },
    ];
    const enriched = models.map((m) => {
      const card = modelIntelligenceService.getLivenessCard(m.owned_by, m.root || m.id);
      const currency = modelIntelligenceService.analyzeCurrency(m.root || m.id, m.owned_by);
      return {
        ...m,
        health: {
          status: card.status,
          is_alive: card.is_alive,
          latency_ms: card.latencyP95Ms,
        },
        currency: {
          tier: currency.tier,
          is_latest_generation: currency.is_latest_generation,
          has_superior_alternative: currency.has_superior_alternative,
          superior_alternative: currency.superior_model,
        },
      };
    });
    return reply.send({ object: "list", data: enriched });
  });

  fastify.get("/v1/fleet/stats", async (_request: FastifyRequest, reply: FastifyReply) => {
    const detailed = keyPoolManager.getDetailedStats();
    const totalActive = Object.values(detailed.providers).reduce((sum, p) => sum + p.activeKeys, 0);
    return reply.send({
      gateway: "Fast Multi-Tier Multimodal Gateway v3.0",
      status: totalActive > 0 ? "operational" : "degraded_cooldown",
      keyPools: keyPoolManager.getStats(),
      keyDiagnostics: detailed,
      swarm: swarmSmoother.getStats(),
    });
  });
}
