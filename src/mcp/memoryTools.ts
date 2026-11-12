import { McpToolDefinition, McpToolCallResult } from "./types.js";
import { embeddingsDispatcher } from "../engine/fastGateway/embeddingsDispatcher.js";
import { vectorMemory } from "../memory/vectorMemory.js";
import { resolveStrictTenantNamespace } from "../memory/tenantNamespace.js";

export const MCP_MEMORY_TOOLS: McpToolDefinition[] = [
  {
    name: "ai_memory_store",
    description: "Store persistent cognitive memory in vector store with strict multi-tenant namespace isolation.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Strict tenant UUID isolating company knowledge." },
        namespace: { type: "string", description: "Sub-namespace or legacy namespace." },
        content: { type: "string", description: "Text content, verified fact, or learned rule to store." },
        metadata: { type: "object", description: "Optional metadata object." },
      },
      required: ["content"],
    },
  },
  {
    name: "ai_memory_search",
    description: "Semantic search across tenant-isolated business memory using cosine similarity.",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Strict tenant UUID isolating company knowledge." },
        namespace: { type: "string", description: "Sub-namespace or legacy namespace." },
        query: { type: "string", description: "Natural language query to find semantically relevant memories." },
        topK: { type: "number", description: "Maximum number of relevant results (default: 5)." },
        minScore: { type: "number", description: "Minimum cosine similarity score (-1.0 to 1.0, default: -1.0)." },
      },
      required: ["query"],
    },
  },
];

export async function executeMemoryMcpTool(name: string, args: Record<string, any>): Promise<McpToolCallResult | null> {
  if (name === "ai_memory_store") {
    const resolved = resolveStrictTenantNamespace({
      bodyTenantId: args.tenantId ? String(args.tenantId) : undefined,
      namespace: args.namespace ? String(args.namespace) : undefined,
      defaultSubNamespace: "business_knowledge",
    });
    const content = String(args.content || "");
    const metadata = args.metadata && typeof args.metadata === "object" ? args.metadata : {};

    const embResult = await embeddingsDispatcher.getEmbeddings(content);
    const record = await vectorMemory.store(resolved.namespace, content, embResult.embeddings[0], metadata);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "stored",
            id: record.id,
            tenantId: resolved.tenantId,
            namespace: record.namespace,
            content: record.content,
            metadata: record.metadata,
            createdAt: record.createdAt,
          }, null, 2),
        },
      ],
    };
  }

  if (name === "ai_memory_search") {
    const resolved = resolveStrictTenantNamespace({
      bodyTenantId: args.tenantId ? String(args.tenantId) : undefined,
      namespace: args.namespace ? String(args.namespace) : undefined,
      defaultSubNamespace: "business_knowledge",
    });
    const query = String(args.query || "");
    const topK = typeof args.topK === "number" ? args.topK : 5;
    const minScore = typeof args.minScore === "number" ? args.minScore : -1.0;

    const embResult = await embeddingsDispatcher.getEmbeddings(query);
    const matches = await vectorMemory.search(resolved.namespace, embResult.embeddings[0], topK, minScore);

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            tenantId: resolved.tenantId,
            namespace: resolved.namespace,
            query,
            totalMatches: matches.length,
            matches: matches.map((m) => ({
              id: m.id,
              content: m.content,
              score: m.score,
              metadata: m.metadata,
              createdAt: m.createdAt,
            })),
          }, null, 2),
        },
      ],
    };
  }

  return null;
}
