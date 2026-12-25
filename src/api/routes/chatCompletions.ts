import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { FastInferenceDispatcher } from "../../engine/fastGateway/fastDispatcher.js";
import { keyPoolManager } from "../../engine/fastGateway/keyPoolManager.js";
import { swarmSmoother } from "../../engine/fastGateway/swarmConcurrencySmoother.js";
import { ChatCompletionRequest } from "../../engine/fastGateway/types.js";
import { vectorMemory } from "../../memory/vectorMemory.js";
import { embeddingsDispatcher } from "../../engine/fastGateway/embeddingsDispatcher.js";
import {
  resolveStrictTenantNamespace,
  TenantIsolationError,
} from "../../memory/tenantNamespace.js";
import { modelIntelligenceService } from "../../engine/fastGateway/modelIntelligenceService.js";

const chatSchema = z.object({
  model: z.string().optional(),
  models: z.array(z.string()).optional(),
  namespace: z.string().optional(),
  tenantId: z.string().optional(),
  mode: z.enum(["standard", "intake", "roleplay", "feedback_learn"]).optional(),
  messages: z.array(
    z.object({
      role: z.enum(["system", "user", "assistant"]),
      content: z.string(),
    })
  ).min(1, "At least one message is required"),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
  stream: z.boolean().optional(),
  response_format: z.object({ type: z.enum(["text", "json_object"]) }).optional(),
});

export async function chatCompletionsRoutes(fastify: FastifyInstance): Promise<void> {
  // POST /v1/chat/completions -> Direct ultra-fast inference with strict MADAR | ABOP tenant isolation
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

    // Multi-Tenant MADAR | ABOP Business Memory & Sovereign Guardrail Injection
    if (resolvedNs && (resolvedNs.isTenantScoped || resolvedNs.namespace !== "default")) {
      try {
        const lastUserMsg = [...payload.messages].reverse().find(m => m.role === "user")?.content || "";
        if (lastUserMsg) {
          const emb = await embeddingsDispatcher.getEmbeddings(lastUserMsg);
          const memories = await vectorMemory.search(resolvedNs.namespace, emb.embeddings[0], 4);
          const relevant = memories.filter(m => (m.score ?? 0) > 0.35);

          if (relevant.length > 0) {
            const memoryContext = relevant.map(m => `- ${m.content}`).join("\n");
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

      try {
        const fullRes = await FastInferenceDispatcher.dispatch(payload);
        const text = fullRes.choices[0]?.message.content || "";
        const id = fullRes.id;
        const model = fullRes.model;

        // Stream words rapidly to client
        const words = text.split(/(\s+)/);
        for (const word of words) {
          if (!word) continue;
          const chunk = {
            id,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: { content: word }, finish_reason: null }],
          };
          reply.raw.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }

        const finishChunk = {
          id,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: fullRes.usage,
        };
        reply.raw.write(`data: ${JSON.stringify(finishChunk)}\n\n`);
        reply.raw.write("data: [DONE]\n\n");
        reply.raw.end();
        return reply;
      } catch (err: any) {
        reply.raw.write(`data: {"error":{"message":${JSON.stringify(err.message || "Inference failed")}}}\n\n`);
        reply.raw.end();
        return reply;
      }
    }

    try {
      const response = await FastInferenceDispatcher.dispatch(payload);
      return reply.status(200).send(response);
    } catch (err: any) {
      return reply.status(502).send({
        error: {
          message: err.message || "Failed to process chat completion across all provider tiers",
          type: "provider_error",
        },
      });
    }
  });

  // GET /v1/models -> Standard OpenAI list of models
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
        description: "Master Cognitive Orchestrator: Smart semantic auto-routing across 17 keys and 5 providers",
        tier: "flagship",
        context_window: 1048576,
      },
      {
        id: "free/gemini-3.8-flash",
        object: "model",
        created: 1735689600,
        owned_by: "google",
        permission: [],
        root: "free/gemini-3.8-flash",
        parent: null,
        description: "Google 2026 Next-Gen Flagship: 1M Context Window, Deep Analytics, Long Documents & Multimodal",
        tier: "tier-1-heavy",
        context_window: 1048576,
      },
      {
        id: "free/qwen-3.8-max",
        object: "model",
        created: 1735689600,
        owned_by: "qwen",
        permission: [],
        root: "free/qwen-3.8-max",
        parent: null,
        description: "Premier Arabic & Mathematics Titan: Flawless Arabic grammar, Deep Logic, Complex Business & Financial Formulations",
        tier: "tier-1-heavy",
        context_window: 1048576,
      },
      {
        id: "free/deepseek-v4.1-flash",
        object: "model",
        created: 1735689600,
        owned_by: "deepseek",
        permission: [],
        root: "free/deepseek-v4.1-flash",
        parent: null,
        description: "Ultra-Fast Diagnostic Reasoning: Root-cause analysis, funnel drop detection, pricing & objection intelligence",
        tier: "tier-1-heavy",
        context_window: 1048576,
      },
      {
        id: "free/glm-5.3-flash",
        object: "model",
        created: 1735689600,
        owned_by: "glm",
        permission: [],
        root: "free/glm-5.3-flash",
        parent: null,
        description: "Instant Conversational Speed: High-throughput client chat, WhatsApp/Instagram bots, sub-second Q&A",
        tier: "tier-2-fast",
        context_window: 1048576,
      },
      {
        id: "free/kimi-k3",
        object: "model",
        created: 1735689600,
        owned_by: "moonshot",
        permission: [],
        root: "free/kimi-k3",
        parent: null,
        description: "Long-Horizon Memory & Multi-Step Instruction Follower: Multi-Tenant Business Copilots & Roleplay",
        tier: "tier-2-fast",
        context_window: 1048576,
      },
      {
        id: "llama-3.3-70b",
        object: "model",
        created: 1735689600,
        owned_by: "groq",
        permission: [],
        root: "llama-3.3-70b",
        parent: null,
        description: "Groq Ultra-Fast LPU Hardware: Realtime Customer Chat & Operations (<400ms Sub-second Latency)",
        tier: "tier-2-fast",
        context_window: 131072,
      },
      {
        id: "llama-3.1-8b",
        object: "model",
        created: 1735689600,
        owned_by: "groq",
        permission: [],
        root: "llama-3.1-8b",
        parent: null,
        description: "Groq Instant Micro-tasks Engine: 72,000 req/day, 850 tok/s for badges, tagging, classification",
        tier: "tier-3-micro",
        context_window: 131072,
      },
      {
        id: "gemini-3.8-flash",
        object: "model",
        created: 1735689600,
        owned_by: "google",
        permission: [],
        root: "gemini-3.8-flash",
        parent: null,
        description: "Google DeepMind Direct Cloud Fleet: High-bandwidth multimodal, 1M+ context & planning tier",
        tier: "tier-2-fast",
        context_window: 1048576,
      },
      {
        id: "deepseek-r1",
        object: "model",
        created: 1735689600,
        owned_by: "openrouter",
        permission: [],
        root: "deepseek-r1",
        parent: null,
        description: "OpenRouter Deep Reasoning Tier: Multi-step reasoning failover",
        tier: "tier-1-heavy",
        context_window: 65536,
      },
      {
        id: "cloudflare-llama-3.1",
        object: "model",
        created: 1735689600,
        owned_by: "cloudflare",
        permission: [],
        root: "cloudflare-llama-3.1",
        parent: null,
        description: "Serverless Edge Redundancy Tier: Global Edge deployment with zero cold start",
        tier: "tier-3-micro",
        context_window: 8192,
      },
    ];
    const enriched = models.map((m) => {
      const card = modelIntelligenceService.getLivenessCard(m.owned_by, m.id);
      const currency = modelIntelligenceService.analyzeCurrency(m.id, m.owned_by);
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

  // GET /v1/fleet/stats -> Active/cooldown keys count across all 18 keys & swarm concurrency
  fastify.get("/v1/fleet/stats", async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send({
      gateway: "Fast Multi-Tier Gateway",
      status: "operational",
      keyPools: keyPoolManager.getStats(),
      swarm: swarmSmoother.getStats(),
    });
  });
}
