import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { multimodalInputTypes } from "../../domain/copilot/types.js";
import {
  IntakeValidationError,
  MultimodalIntakeService,
} from "../../copilot/multimodalIntakeService.js";
import {
  resolveStrictTenantNamespace,
  TenantIsolationError,
} from "../../memory/tenantNamespace.js";

const intakeSchema = z.object({
  tenantId: z.string().min(1).optional(),
  inputType: z.enum(multimodalInputTypes).default("text"),
  content: z.string().optional(),
  sourceUrl: z.string().optional(),
  fileName: z.string().optional(),
  mimeType: z.string().optional(),
  transcript: z.string().optional(),
  mediaSummary: z.string().optional(),
  model: z.string().optional(),
  persistToMemory: z.boolean().optional().default(true),
  useDeterministicFallbackOnly: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export async function multimodalIntakeRoutes(fastify: FastifyInstance): Promise<void> {
  // POST /v1/multimodal/intake -> Multi-format fact extraction + structured tool calls
  fastify.post("/v1/multimodal/intake", async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = intakeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "INVALID_INTAKE_PAYLOAD",
        message: "Invalid multimodal intake request payload.",
        details: parsed.error.format(),
      });
    }

    try {
      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: parsed.data.tenantId,
        defaultSubNamespace: "business_knowledge",
        requireTenant: true,
      });

      const result = await MultimodalIntakeService.process({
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
      if (err instanceof IntakeValidationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({
        error: "INTAKE_PROCESSING_FAILED",
        message: err?.message || "Failed to process multimodal intake",
      });
    }
  });
}
