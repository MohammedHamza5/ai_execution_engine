import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { customerPersonas, roleplayChannels } from "../../domain/copilot/types.js";
import { RoleplayService } from "../../copilot/roleplayService.js";
import {
  resolveStrictTenantNamespace,
  TenantIsolationError,
} from "../../memory/tenantNamespace.js";

const groundedFactInputSchema = z.object({
  id: z.string().optional(),
  subjectType: z.string().optional(),
  predicate: z.string().min(1),
  typedValue: z.string().min(1),
  confidence: z.number().min(0).max(1).optional(),
});

const roleplayTurnSchema = z.object({
  tenantId: z.string().min(1).optional(),
  sessionId: z.string().optional(),
  channel: z.enum(roleplayChannels).default("whatsapp"),
  customerPersona: z.enum(customerPersonas).default("price_hesitant"),
  customPersonaNote: z.string().optional(),
  customerMessage: z.string().min(1, "customerMessage cannot be empty"),
  conversationHistory: z
    .array(
      z.object({
        role: z.enum(["customer", "employee"]),
        content: z.string(),
      })
    )
    .optional(),
  groundedFacts: z.array(groundedFactInputSchema).optional(),
  learnedRules: z.array(z.string()).optional(),
  companyName: z.string().optional(),
  model: z.string().optional(),
  useDeterministicFallbackOnly: z.boolean().optional(),
});

const roleplayFeedbackSchema = z.object({
  tenantId: z.string().min(1).optional(),
  sessionId: z.string().optional(),
  channel: z.enum(roleplayChannels).default("whatsapp"),
  customerPersona: z.enum(customerPersonas).default("price_hesitant"),
  customerMessage: z.string().min(1),
  previousReply: z.string().min(1),
  correctionFeedback: z.string().min(2, "correctionFeedback is required"),
  groundedFacts: z.array(groundedFactInputSchema).optional(),
  learnedRules: z.array(z.string()).optional(),
  companyName: z.string().optional(),
  model: z.string().optional(),
  useDeterministicFallbackOnly: z.boolean().optional(),
});

export async function roleplayRoutes(fastify: FastifyInstance): Promise<void> {
  // POST /v1/roleplay/turn -> Simulates company employee response to owner playing customer
  fastify.post("/v1/roleplay/turn", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = roleplayTurnSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "INVALID_ROLEPLAY_REQUEST",
        message: "Invalid roleplay turn payload.",
        details: parsed.error.format(),
      });
    }

    try {
      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: parsed.data.tenantId,
        defaultSubNamespace: "roleplay_rules",
        requireTenant: true,
      });

      const result = await RoleplayService.simulateTurn({
        ...parsed.data,
        tenantId: resolved.tenantId!,
      });

      return reply.status(200).send({
        success: true,
        ...result,
      });
    } catch (err: any) {
      if (err instanceof TenantIsolationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({
        error: "ROLEPLAY_FAILED",
        message: err?.message || "Failed to execute roleplay turn",
      });
    }
  });

  // POST /v1/roleplay/feedback -> Learns rule from owner correction and regenerates reply immediately
  fastify.post("/v1/roleplay/feedback", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = roleplayFeedbackSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "INVALID_ROLEPLAY_FEEDBACK",
        message: "Invalid roleplay feedback payload.",
        details: parsed.error.format(),
      });
    }

    try {
      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: parsed.data.tenantId,
        defaultSubNamespace: "roleplay_rules",
        requireTenant: true,
      });

      const result = await RoleplayService.learnFromFeedback({
        ...parsed.data,
        tenantId: resolved.tenantId!,
      });

      return reply.status(200).send({
        success: true,
        ...result,
      });
    } catch (err: any) {
      if (err instanceof TenantIsolationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({
        error: "ROLEPLAY_FEEDBACK_FAILED",
        message: err?.message || "Failed to learn from roleplay feedback",
      });
    }
  });
}
