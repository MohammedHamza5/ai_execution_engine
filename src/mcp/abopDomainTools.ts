import { randomUUID } from "node:crypto";
import { embeddingsDispatcher } from "../engine/fastGateway/embeddingsDispatcher.js";
import { resolveStrictTenantNamespace } from "../memory/tenantNamespace.js";
import { vectorMemory } from "../memory/vectorMemory.js";
import { McpExternalBridge, mcpExternalBridge } from "./mcpExternalBridge.js";
import { AiToolCallProposal, McpToolCallResult, McpToolDefinition } from "./types.js";

const VALID_CRM_PIPELINE_STAGES = [
  "new_lead",
  "contacted",
  "qualified",
  "viewing_or_proposal",
  "negotiation",
  "won",
  "lost",
  "dormant",
] as const;

export const ABOP_DOMAIN_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "catalog_search_units",
    description:
      "Search available real-estate units or products and prices strictly isolated by tenantId (routes to registered catalog/ERP MCP server or tenant knowledge memory).",
    mutability: "read_only",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Strict tenant UUID isolating catalog inventory." },
        query: { type: "string", description: "Search keywords (e.g. villa, district, bedrooms)." },
        category: { type: "string", description: "Optional unit/product category filter." },
        district: { type: "string", description: "Optional city/district filter." },
        maxPrice: { type: "number", description: "Optional maximum budget filter in major currency units." },
        currency: { type: "string", description: "Optional currency code (e.g. SAR, EGP, AED)." },
        limit: { type: "number", description: "Max units to return (default 5)." },
      },
      required: ["tenantId"],
    },
  },
  {
    name: "calendar_check_slots",
    description:
      "Check available viewing or meeting time slots for a tenant via their isolated calendar MCP bridge (Google Calendar / Cal.com).",
    mutability: "read_only",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Strict tenant UUID." },
        dateFrom: { type: "string", description: "ISO 8601 start date/time window." },
        dateTo: { type: "string", description: "Optional ISO 8601 end date/time window." },
        timezone: { type: "string", description: "IANA timezone (default Asia/Riyadh)." },
        unitSku: { type: "string", description: "Optional property SKU / viewing resource code." },
      },
      required: ["tenantId", "dateFrom"],
    },
  },
  {
    name: "calendar_book_viewing",
    description:
      "Mutating proposal tool requesting a customer viewing or meeting booking. Always produces a governed AiToolCallProposal requiring ABOP approval.",
    mutability: "mutating",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Strict tenant UUID." },
        customerName: { type: "string", description: "Customer full name." },
        customerPhone: { type: "string", description: "E.164 phone number if available." },
        contactId: { type: "string", description: "Optional ABOP contact UUID." },
        unitSku: { type: "string", description: "Optional property/unit SKU code." },
        slotStartIso: { type: "string", description: "Requested ISO 8601 appointment timestamp." },
        channel: { type: "string", description: "Originating customer channel (never whatsapp_owner)." },
        notes: { type: "string", description: "Viewing context or requirements." },
        channelPolicyMode: {
          type: "string",
          enum: ["require_approval", "observe_draft_only"],
          description: "ABOP channel autonomy policy governing execution.",
        },
      },
      required: ["tenantId", "customerName", "slotStartIso"],
    },
  },
  {
    name: "crm_transition_stage",
    description:
      "Mutating proposal tool recommending a CRM deal pipeline stage transition when explicit conversational evidence is present.",
    mutability: "mutating",
    inputSchema: {
      type: "object",
      properties: {
        tenantId: { type: "string", description: "Strict tenant UUID." },
        accountId: { type: "string", description: "Target CRM Account UUID or identifier." },
        targetStage: {
          type: "string",
          enum: [...VALID_CRM_PIPELINE_STAGES],
          description: "Next DealPipelineStage.",
        },
        evidenceSnippet: {
          type: "string",
          description: "Exact customer quote or verifiable event justifying stage progression.",
        },
        reason: { type: "string", description: "Concise rationale for audit trail." },
        channelPolicyMode: {
          type: "string",
          enum: ["require_approval", "observe_draft_only"],
          description: "ABOP channel autonomy policy.",
        },
      },
      required: ["tenantId", "accountId", "targetStage", "evidenceSnippet"],
    },
  },
];

function okJson(payload: unknown): McpToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(message: string): McpToolCallResult {
  return {
    content: [{ type: "text", text: message }],
    isError: true,
  };
}

export async function executeAbopDomainMcpTool(
  name: string,
  args: Record<string, unknown>,
  bridge: McpExternalBridge = mcpExternalBridge
): Promise<McpToolCallResult | null> {
  switch (name) {
    case "catalog_search_units":
      return handleCatalogSearch(args, bridge);
    case "calendar_check_slots":
      return handleCalendarCheckSlots(args, bridge);
    case "calendar_book_viewing":
      return handleCalendarBookViewing(args, bridge);
    case "crm_transition_stage":
      return handleCrmTransitionStage(args);
    default:
      return null;
  }
}

async function handleCatalogSearch(
  args: Record<string, unknown>,
  bridge: McpExternalBridge
): Promise<McpToolCallResult> {
  const tenantId = String(args.tenantId ?? "").trim();
  if (!tenantId) {
    return errorResult("catalog_search_units requires a valid tenantId.");
  }

  const query = String(args.query ?? "").trim();
  const category = args.category ? String(args.category).trim() : undefined;
  const district = args.district ? String(args.district).trim() : undefined;
  const maxPrice = typeof args.maxPrice === "number" && Number.isFinite(args.maxPrice) ? args.maxPrice : undefined;
  const currency = args.currency ? String(args.currency).trim().toUpperCase() : "SAR";
  const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.max(1, Math.min(20, args.limit)) : 5;

  const catalogServer = bridge.findFirstEnabledByCategory(tenantId, ["catalog", "erp", "sheets"]);
  if (
    catalogServer &&
    bridge.classifyTool(tenantId, catalogServer.serverId, "catalog_search_units") === "read_only"
  ) {
    const externalOutcome = await bridge.invokeTool({
      tenantId,
      serverId: catalogServer.serverId,
      toolName: "catalog_search_units",
      arguments: { query, category, district, maxPrice, currency, limit },
    });
    return okJson({
      tenantId,
      classification: "read_only",
      source: "external_mcp",
      serverId: catalogServer.serverId,
      result: externalOutcome.data,
    });
  }

  // Fallback: tenant-isolated semantic search inside vectorMemory
  const resolved = resolveStrictTenantNamespace({
    bodyTenantId: tenantId,
    defaultSubNamespace: "business_knowledge",
  });
  const effectiveQuery = [query, category, district].filter(Boolean).join(" ").trim() || "unit";
  const emb = await embeddingsDispatcher.getEmbeddings(effectiveQuery);
  const rawMatches = await vectorMemory.search(resolved.namespace, emb.embeddings[0], limit * 2, -1.0);

  const filtered = rawMatches
    .filter((m) => {
      if (maxPrice !== undefined && typeof m.metadata?.price === "number" && m.metadata.price > maxPrice) {
        return false;
      }
      if (district && !m.content.toLowerCase().includes(district.toLowerCase())) {
        return false;
      }
      return true;
    })
    .slice(0, limit);

  return okJson({
    tenantId: resolved.tenantId,
    classification: "read_only",
    source: "tenant_knowledge_memory",
    filters: { query, category, district, maxPrice, currency },
    totalMatches: filtered.length,
    units: filtered.map((m) => ({
      id: m.id,
      content: m.content,
      metadata: m.metadata,
      score: m.score,
    })),
  });
}

async function handleCalendarCheckSlots(
  args: Record<string, unknown>,
  bridge: McpExternalBridge
): Promise<McpToolCallResult> {
  const tenantId = String(args.tenantId ?? "").trim();
  const dateFrom = String(args.dateFrom ?? "").trim();
  if (!tenantId || !dateFrom) {
    return errorResult("calendar_check_slots requires tenantId and dateFrom.");
  }

  const calendarServer = bridge.findFirstEnabledByCategory(tenantId, ["calendar"]);
  if (
    calendarServer &&
    bridge.classifyTool(tenantId, calendarServer.serverId, "calendar_check_slots") === "read_only"
  ) {
    const outcome = await bridge.invokeTool({
      tenantId,
      serverId: calendarServer.serverId,
      toolName: "calendar_check_slots",
      arguments: {
        dateFrom,
        dateTo: args.dateTo ? String(args.dateTo) : undefined,
        timezone: args.timezone ? String(args.timezone) : "Asia/Riyadh",
        unitSku: args.unitSku ? String(args.unitSku) : undefined,
      },
    });
    return okJson({
      tenantId,
      classification: "read_only",
      source: "external_mcp",
      serverId: calendarServer.serverId,
      result: outcome.data,
    });
  }

  return okJson({
    tenantId,
    classification: "read_only",
    source: "unconfigured_external_calendar",
    slots: [],
    messageAr:
      "لم يتم ربط خادم تقويم خارجي (Google Calendar / Cal.com) لهذه المنشأة بعد؛ يمكنك عرض المواعيد المقترحة عبر تنسيق الفريق.",
  });
}

function handleCalendarBookViewing(
  args: Record<string, unknown>,
  bridge: McpExternalBridge
): McpToolCallResult {
  const tenantId = String(args.tenantId ?? "").trim();
  const customerName = String(args.customerName ?? "").trim();
  const slotStartIso = String(args.slotStartIso ?? "").trim();
  if (!tenantId || !customerName || !slotStartIso) {
    return errorResult("calendar_book_viewing requires tenantId, customerName, and slotStartIso.");
  }

  const channel = args.channel ? String(args.channel).trim().toLowerCase() : "whatsapp_business";
  if (channel === "whatsapp_owner") {
    return errorResult("calendar_book_viewing must never target whatsapp_owner.");
  }

  const calendarServer = bridge.findFirstEnabledByCategory(tenantId, ["calendar"]);
  const policyMode =
    args.channelPolicyMode === "observe_draft_only" ? "observe_draft_only" : "require_approval";
  const unitSku = args.unitSku ? String(args.unitSku).trim() : undefined;

  const proposal: AiToolCallProposal = {
    proposalId: `prop-${randomUUID()}`,
    tenantId: tenantId.toLowerCase(),
    name: "calendar_book_viewing",
    classification: "mutating",
    source: calendarServer ? "external_mcp" : "abop_mcp_domain",
    externalServerId: calendarServer?.serverId,
    arguments: {
      tenantId,
      customerName,
      customerPhone: args.customerPhone ? String(args.customerPhone).trim() : undefined,
      contactId: args.contactId ? String(args.contactId).trim() : undefined,
      unitSku,
      slotStartIso,
      channel,
      notes: args.notes ? String(args.notes).trim() : undefined,
    },
    requiresApproval: true,
    channelPolicyMode: policyMode,
    status: "pending_abop_approval",
    summaryAr: unitSku
      ? `اقتراح حجز معاينة للعميل (${customerName}) على الوحدة (${unitSku}) بتاريخ ${slotStartIso}.`
      : `اقتراح حجز موعد معاينة/اجتماع للعميل (${customerName}) بتاريخ ${slotStartIso}.`,
    createdAt: new Date().toISOString(),
  };

  return okJson({
    executed: false,
    classification: "mutating",
    proposal,
  });
}

function handleCrmTransitionStage(args: Record<string, unknown>): McpToolCallResult {
  const tenantId = String(args.tenantId ?? "").trim();
  const accountId = String(args.accountId ?? "").trim();
  const targetStage = String(args.targetStage ?? "").trim().toLowerCase();
  const evidenceSnippet = String(args.evidenceSnippet ?? "").trim();

  if (!tenantId || !accountId || !targetStage) {
    return errorResult("crm_transition_stage requires tenantId, accountId, and targetStage.");
  }
  if (!VALID_CRM_PIPELINE_STAGES.includes(targetStage as (typeof VALID_CRM_PIPELINE_STAGES)[number])) {
    return errorResult(
      `Invalid targetStage '${targetStage}'. Expected one of: ${VALID_CRM_PIPELINE_STAGES.join(", ")}.`
    );
  }
  if (evidenceSnippet.length < 6) {
    return errorResult(
      "crm_transition_stage requires explicit conversational evidenceSnippet (at least 6 characters)."
    );
  }

  const policyMode =
    args.channelPolicyMode === "observe_draft_only" ? "observe_draft_only" : "require_approval";

  const proposal: AiToolCallProposal = {
    proposalId: `prop-${randomUUID()}`,
    tenantId: tenantId.toLowerCase(),
    name: "crm_transition_stage",
    classification: "mutating",
    source: "abop_mcp_domain",
    arguments: {
      tenantId,
      accountId,
      targetStage,
      reason: args.reason ? String(args.reason).trim() : undefined,
      evidenceSnippet,
    },
    requiresApproval: true,
    channelPolicyMode: policyMode,
    status: "pending_abop_approval",
    summaryAr: `اقتراح ترقية مرحلة العميل (${accountId}) إلى "${targetStage}" بناءً على دليل حواري موثق.`,
    evidenceSnippet,
    createdAt: new Date().toISOString(),
  };

  return okJson({
    executed: false,
    classification: "mutating",
    proposal,
  });
}
