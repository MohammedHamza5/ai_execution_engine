import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { embeddingsDispatcher } from "../../engine/fastGateway/embeddingsDispatcher.js";
import { vectorMemory } from "../../memory/vectorMemory.js";
import {
  resolveStrictTenantNamespace,
  TenantIsolationError,
} from "../../memory/tenantNamespace.js";

const storeSchema = z.object({
  tenantId: z.string().min(1).optional(),
  namespace: z.string().min(1).optional(),
  content: z.string().min(1),
  metadata: z.record(z.any()).optional().default({}),
});

const searchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  namespace: z.string().min(1).optional(),
  query: z.string().min(1),
  topK: z.number().int().min(1).max(50).optional().default(5),
  minScore: z.number().min(-1).max(1).optional().default(-1.0),
});

const listSchema = z.object({
  tenantId: z.string().min(1),
  namespace: z.string().min(1).optional(),
});

const deleteSchema = z.object({
  tenantId: z.string().min(1),
  namespace: z.string().min(1).optional(),
  recordId: z.string().min(1),
});

const clearSchema = z.object({
  tenantId: z.string().min(1),
  namespace: z.string().min(1).optional(),
});

export async function memoryRoutes(fastify: FastifyInstance): Promise<void> {
  // POST /v1/memory/store -> Embeds content and stores in strict tenant-isolated memory
  fastify.post("/v1/memory/store", async (request: FastifyRequest, reply: FastifyReply) => {
    const parse = storeSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({ error: "Invalid store schema", details: parse.error.format() });
    }

    try {
      const { tenantId, namespace, content, metadata } = parse.data;
      if (!tenantId && !namespace && !request.headers["x-tenant-id"]) {
        return reply.status(400).send({ error: "Either tenantId or namespace is required" });
      }

      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: tenantId,
        namespace,
        defaultSubNamespace: "business_knowledge",
      });

      const embResult = await embeddingsDispatcher.getEmbeddings(content);
      const embedding = embResult.embeddings[0];
      const enrichedMeta = resolved.tenantId
        ? { ...metadata, tenantId: resolved.tenantId }
        : metadata;

      const record = await vectorMemory.store(resolved.namespace, content, embedding, enrichedMeta);
      return reply.status(201).send({
        success: true,
        tenantId: resolved.tenantId,
        record: {
          id: record.id,
          namespace: record.namespace,
          content: record.content,
          metadata: record.metadata,
          createdAt: record.createdAt,
        },
      });
    } catch (err: any) {
      if (err instanceof TenantIsolationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({ error: err.message || "Failed to store memory" });
    }
  });

  // POST /v1/memory/search -> Embeds query and returns cosine similar memories within tenant isolation
  fastify.post("/v1/memory/search", async (request: FastifyRequest, reply: FastifyReply) => {
    const parse = searchSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({ error: "Invalid search schema", details: parse.error.format() });
    }

    try {
      const { tenantId, namespace, query, topK, minScore } = parse.data;
      if (!tenantId && !namespace && !request.headers["x-tenant-id"]) {
        return reply.status(400).send({ error: "Either tenantId or namespace is required" });
      }

      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: tenantId,
        namespace,
        defaultSubNamespace: "business_knowledge",
      });

      const embResult = await embeddingsDispatcher.getEmbeddings(query);
      const queryEmbedding = embResult.embeddings[0];

      const results = await vectorMemory.search(resolved.namespace, queryEmbedding, topK, minScore);
      return reply.send({
        success: true,
        tenantId: resolved.tenantId,
        namespace: resolved.namespace,
        matches: results.map((r) => ({
          id: r.id,
          content: r.content,
          metadata: r.metadata,
          score: r.score,
          createdAt: r.createdAt,
        })),
      });
    } catch (err: any) {
      if (err instanceof TenantIsolationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({ error: err.message || "Failed to search memory" });
    }
  });

  // POST /v1/memory/list -> Lists stored rules/facts strictly inside the tenant namespace
  fastify.post("/v1/memory/list", async (request: FastifyRequest, reply: FastifyReply) => {
    const parse = listSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({ error: "Invalid list schema", details: parse.error.format() });
    }

    try {
      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: parse.data.tenantId,
        namespace: parse.data.namespace,
        defaultSubNamespace: "business_knowledge",
        requireTenant: true,
      });

      const records = await vectorMemory.listNamespaceAsync(resolved.namespace);
      return reply.send({
        success: true,
        tenantId: resolved.tenantId,
        namespace: resolved.namespace,
        records: records.map((r) => ({
          id: r.id,
          content: r.content,
          metadata: r.metadata,
          createdAt: r.createdAt,
        })),
      });
    } catch (err: any) {
      if (err instanceof TenantIsolationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({ error: err.message || "Failed to list memory" });
    }
  });

  // POST /v1/memory/delete -> Deletes a specific learned rule/memory record inside tenant scope (rollback)
  fastify.post("/v1/memory/delete", async (request: FastifyRequest, reply: FastifyReply) => {
    const parse = deleteSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({ error: "Invalid delete schema", details: parse.error.format() });
    }

    try {
      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: parse.data.tenantId,
        namespace: parse.data.namespace,
        defaultSubNamespace: "business_knowledge",
        requireTenant: true,
      });

      const deleted = await vectorMemory.deleteRecord(resolved.namespace, parse.data.recordId);
      return reply.send({
        success: true,
        deleted,
        tenantId: resolved.tenantId,
        namespace: resolved.namespace,
      });
    } catch (err: any) {
      if (err instanceof TenantIsolationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({ error: err.message || "Failed to delete memory" });
    }
  });

  // POST /v1/memory/clear -> Clears all stored memories inside a strict tenant namespace
  fastify.post("/v1/memory/clear", async (request: FastifyRequest, reply: FastifyReply) => {
    const parse = clearSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({ error: "Invalid clear schema", details: parse.error.format() });
    }

    try {
      const resolved = resolveStrictTenantNamespace({
        request,
        bodyTenantId: parse.data.tenantId,
        namespace: parse.data.namespace,
        defaultSubNamespace: "business_knowledge",
        requireTenant: true,
      });

      const clearedCount = await vectorMemory.clearNamespaceAsync(resolved.namespace);
      return reply.send({
        success: true,
        clearedCount,
        tenantId: resolved.tenantId,
        namespace: resolved.namespace,
      });
    } catch (err: any) {
      if (err instanceof TenantIsolationError) {
        return reply.status(err.statusCode).send({ error: err.code, message: err.message });
      }
      return reply.status(500).send({ error: err.message || "Failed to clear memory" });
    }
  });
}
