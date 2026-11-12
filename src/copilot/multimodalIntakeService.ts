import { randomUUID } from "node:crypto";
import { FastInferenceDispatcher } from "../engine/fastGateway/fastDispatcher.js";
import { BillingUsage } from "../engine/fastGateway/types.js";
import { embeddingsDispatcher } from "../engine/fastGateway/embeddingsDispatcher.js";
import { vectorMemory } from "../memory/vectorMemory.js";
import {
  ExtractedFact,
  MultimodalIntakeRequest,
  StructuredToolCall,
  extractedFactSchema,
  structuredToolCallSchema,
} from "../domain/copilot/types.js";

export interface MultimodalIntakeResult {
  tenantId: string;
  inputType: string;
  summaryAr: string;
  facts: ExtractedFact[];
  toolCalls: StructuredToolCall[];
  usedLiveAi: boolean;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  billing: BillingUsage;
  persistedMemoryIds: string[];
}

export class IntakeValidationError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(code: string, message: string, statusCode = 422) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class MultimodalIntakeService {
  public static async process(req: MultimodalIntakeRequest): Promise<MultimodalIntakeResult> {
    const rawParts = [
      req.content?.trim(),
      req.transcript?.trim() ? `التفريغ النصي:\n${req.transcript.trim()}` : undefined,
      req.mediaSummary?.trim() ? `تحليل الوسائط:\n${req.mediaSummary.trim()}` : undefined,
      req.sourceUrl?.trim() ? `الرابط المصدري: ${req.sourceUrl.trim()}` : undefined,
    ].filter((p): p is string => Boolean(p && p.length > 0));

    const combinedText = rawParts.join("\n\n").trim();
    if (!combinedText) {
      throw new IntakeValidationError(
        "UNPROCESSABLE_MEDIA_INPUT",
        `Cannot analyze empty ${req.inputType} intake without text, transcript, mediaSummary, or sourceUrl.`,
        422
      );
    }

    let facts: ExtractedFact[] = [];
    let toolCalls: StructuredToolCall[] = [];
    let summaryAr = "";
    let usedLiveAi = false;
    let usage = {
      prompt_tokens: Math.ceil(combinedText.length / 4),
      completion_tokens: 0,
      total_tokens: Math.ceil(combinedText.length / 4),
    };
    let billing: BillingUsage = {
      provider: "deterministic-parser",
      model_used: "madar-abop-intake-v1",
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: 0,
      total_tokens: usage.total_tokens,
      actual_cost_usd: 0,
    };

    if (!req.useDeterministicFallbackOnly) {
      const live = await this.tryLiveAiExtraction(req, combinedText);
      if (live) {
        facts = live.facts;
        toolCalls = live.toolCalls;
        summaryAr = live.summaryAr;
        usedLiveAi = true;
        usage = live.usage;
        billing = live.billing;
      }
    }

    if (facts.length === 0 && toolCalls.length === 0) {
      const deterministic = this.extractDeterministically(req, combinedText);
      facts = deterministic.facts;
      toolCalls = deterministic.toolCalls;
      summaryAr = deterministic.summaryAr;
      usage.completion_tokens = Math.ceil((summaryAr.length + JSON.stringify(facts).length) / 4);
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      billing = {
        ...billing,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
      };
    }

    const persistedMemoryIds: string[] = [];
    if (req.persistToMemory !== false && facts.length > 0) {
      const ns = `tenant:${req.tenantId.toLowerCase()}:business_knowledge`;
      for (const fact of facts.slice(0, 8)) {
        try {
          const textToStore = `[${fact.subjectType}:${fact.predicate}] ${fact.typedValue} (Evidence: ${fact.evidenceSnippet})`;
          const emb = await embeddingsDispatcher.getEmbeddings(textToStore);
          const rec = await vectorMemory.store(ns, textToStore, emb.embeddings[0], {
            tenantId: req.tenantId,
            inputType: req.inputType,
            subjectType: fact.subjectType,
            predicate: fact.predicate,
            confidence: fact.confidence,
            sourceUrl: req.sourceUrl,
            fileName: req.fileName,
          });
          persistedMemoryIds.push(rec.id);
        } catch {
          // Non-blocking vector persistence
        }
      }
    }

    return {
      tenantId: req.tenantId,
      inputType: req.inputType,
      summaryAr,
      facts,
      toolCalls,
      usedLiveAi,
      usage,
      billing,
      persistedMemoryIds,
    };
  }

  private static async tryLiveAiExtraction(
    req: MultimodalIntakeRequest,
    combinedText: string
  ): Promise<{
    summaryAr: string;
    facts: ExtractedFact[];
    toolCalls: StructuredToolCall[];
    usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    billing: BillingUsage;
  } | null> {
    const systemPrompt = [
      `You are the MADAR | ABOP Multi-Tenant Business Copilot Intake Engine for tenant "${req.tenantId}".`,
      `Extract ONLY verifiable facts from the provided ${req.inputType} content and propose structured tool calls when needed.`,
      `Respond strictly in JSON matching:`,
      `{"summary_ar":"...", "facts":[{"subjectType":"company_profile|product|policy|customer","subjectId":"slug","predicate":"...","typedValue":"...","confidence":0.9,"evidenceSnippet":"exact substring"}], "toolCalls":[{"id":"tc-1","name":"schema_upsert_field|schema_soft_delete_field|crm_patch_custom_fields|knowledge_upsert_claim|policy_update_channel|roleplay_learn_rule","arguments":{},"requiresApproval":true,"summaryAr":"..."}]}`,
    ].join("\n");

    try {
      const res = await FastInferenceDispatcher.dispatch({
        model: req.model || "auto",
        tenantId: req.tenantId,
        mode: "intake",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: combinedText.slice(0, 12000) },
        ],
        response_format: { type: "json_object" },
        temperature: 0.1,
      });

      const rawText = res.choices[0]?.message.content || "{}";
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== "object" || (!Array.isArray(parsed.facts) && !Array.isArray(parsed.toolCalls))) {
        return null;
      }

      const facts: ExtractedFact[] = [];
      for (const item of parsed.facts || []) {
        const candidate = extractedFactSchema.safeParse({
          subjectType: item.subjectType || item.subject_type || "company_profile",
          subjectId: String(item.subjectId || item.subject_id || "general"),
          predicate: String(item.predicate || "company_description"),
          typedValue: String(item.typedValue || item.typed_value || ""),
          confidence: Number(item.confidence ?? 0.9),
          evidenceSnippet: String(item.evidenceSnippet || item.evidence_snippet || combinedText.slice(0, 160)),
        });
        if (candidate.success) facts.push(candidate.data);
      }

      const toolCalls: StructuredToolCall[] = [];
      for (const tc of parsed.toolCalls || []) {
        const candidate = structuredToolCallSchema.safeParse({
          id: String(tc.id || `tc-${randomUUID().slice(0, 8)}`),
          name: tc.name,
          arguments: tc.arguments && typeof tc.arguments === "object" ? tc.arguments : {},
          requiresApproval: tc.requiresApproval ?? true,
          summaryAr: String(tc.summaryAr || tc.summary_ar || `تنفيذ أداة ${tc.name}`),
        });
        if (candidate.success) toolCalls.push(candidate.data);
      }

      if (facts.length === 0 && toolCalls.length === 0) return null;

      return {
        summaryAr:
          typeof parsed.summary_ar === "string" && parsed.summary_ar.trim().length > 0
            ? parsed.summary_ar.trim()
            : `تم تحليل مدخل (${req.inputType}) واستخراج ${facts.length} حقائق و${toolCalls.length} أوامر أدوات منظمة.`,
        facts,
        toolCalls,
        usage: res.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        billing: res.billing || {
          provider: "unknown",
          model_used: res.model,
          prompt_tokens: res.usage?.prompt_tokens || 0,
          completion_tokens: res.usage?.completion_tokens || 0,
          total_tokens: res.usage?.total_tokens || 0,
          actual_cost_usd: 0,
        },
      };
    } catch {
      return null;
    }
  }

  private static extractDeterministically(
    req: MultimodalIntakeRequest,
    combinedText: string
  ): { summaryAr: string; facts: ExtractedFact[]; toolCalls: StructuredToolCall[] } {
    const facts: ExtractedFact[] = [];
    const toolCalls: StructuredToolCall[] = [];
    const lines = combinedText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    // 1. Detect CSV/Excel schema headers and emit schema_upsert_field proposals
    if ((req.inputType === "csv" || req.inputType === "excel") && lines.length > 0) {
      const headerCols = lines[0].split(/[,|\t]/).map((c) => c.trim()).filter(Boolean);
      if (headerCols.length >= 2) {
        for (const col of headerCols.slice(0, 4)) {
          const slug = col.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/gi, "_").replace(/^_|_$/g, "");
          if (slug && !["product", "price", "name", "المنتج", "السعر"].includes(slug)) {
            toolCalls.push({
              id: `tc-${randomUUID().slice(0, 8)}`,
              name: "schema_upsert_field",
              arguments: {
                tenantId: req.tenantId,
                entityType: "account",
                fieldKey: slug,
                fieldType: "string",
                labelAr: col,
                isAiManaged: true,
              },
              requiresApproval: true,
              summaryAr: `إضافة حقل مخصص (${col}) من ملف البيانات إلى مخطط الشركة`,
            });
          }
        }
      }
    }

    // 2. Scan lines for business facts & explicit tool intents
    for (let i = 0; i < lines.length && i < 20; i++) {
      const line = lines[i];
      const lower = line.toLowerCase();

      if (lower.includes("احذف حقل") || lower.includes("delete field") || lower.includes("إخفاء حقل")) {
        toolCalls.push({
          id: `tc-${randomUUID().slice(0, 8)}`,
          name: "schema_soft_delete_field",
          arguments: { tenantId: req.tenantId, entityType: "account", fieldHint: line },
          requiresApproval: true,
          summaryAr: `أرشفة (حذف ناعم) للحقل المشار إليه: ${line.slice(0, 60)}`,
        });
      } else if (
        lower.includes("أضف حقل") ||
        lower.includes("حقل مخصص") ||
        lower.includes("custom field")
      ) {
        toolCalls.push({
          id: `tc-${randomUUID().slice(0, 8)}`,
          name: "schema_upsert_field",
          arguments: {
            tenantId: req.tenantId,
            entityType: "contact",
            fieldKey: `custom_field_${i}`,
            fieldType: "string",
            labelAr: line.slice(0, 40),
          },
          requiresApproval: true,
          summaryAr: `إنشاء/تحديث حقل مخصص: ${line.slice(0, 60)}`,
        });
      }

      if (
        lower.includes("وضع المسودة") ||
        lower.includes("observe_draft_only") ||
        lower.includes("أوقف الرد التلقائي") ||
        lower.includes("الصيد من إنستجرام") ||
        lower.includes("instagram only")
      ) {
        toolCalls.push({
          id: `tc-${randomUUID().slice(0, 8)}`,
          name: "policy_update_channel",
          arguments: {
            tenantId: req.tenantId,
            channel: lower.includes("instagram") || lower.includes("إنستجرام") ? "instagram" : "whatsapp_business",
            mode: lower.includes("مسودة") || lower.includes("observe") || lower.includes("أوقف")
              ? "observe_draft_only"
              : "require_approval",
            note: line,
          },
          requiresApproval: true,
          summaryAr: `تحديث سياسة القناة: ${line.slice(0, 70)}`,
        });
      }

      if (lower.includes("سعر") || lower.includes("ريال") || lower.includes("جنيه") || lower.includes("price") || lower.includes("sar")) {
        facts.push({
          subjectType: "product",
          subjectId: `pricing_${i}`,
          predicate: "price",
          typedValue: line,
          confidence: 0.9,
          evidenceSnippet: line,
        });
      } else if (lower.includes("ضمان") || lower.includes("استرجاع") || lower.includes("warranty") || lower.includes("refund")) {
        facts.push({
          subjectType: "policy",
          subjectId: `policy_${i}`,
          predicate: "refund_policy",
          typedValue: line,
          confidence: 0.91,
          evidenceSnippet: line,
        });
      } else if (lower.includes("توصيل") || lower.includes("الرياض") || lower.includes("جدة") || lower.includes("القاهرة") || lower.includes("delivery")) {
        facts.push({
          subjectType: "company_profile",
          subjectId: `coverage_${i}`,
          predicate: "delivery_window",
          typedValue: line,
          confidence: 0.88,
          evidenceSnippet: line,
        });
      } else if (lower.includes("عميل") || lower.includes("عيادات") || lower.includes("شركات") || lower.includes("target")) {
        facts.push({
          subjectType: "customer",
          subjectId: `icp_${i}`,
          predicate: "target_region",
          typedValue: line,
          confidence: 0.87,
          evidenceSnippet: line,
        });
      }
    }

    if (req.sourceUrl && facts.length === 0) {
      facts.push({
        subjectType: "company_profile",
        subjectId: "web_source",
        predicate: "company_description",
        typedValue: `مصدر موثق للشركة عبر الرابط: ${req.sourceUrl}`,
        confidence: 0.86,
        evidenceSnippet: combinedText.slice(0, 220),
      });
    }

    if (facts.length === 0) {
      facts.push({
        subjectType: "company_profile",
        subjectId: req.fileName?.replace(/[^a-zA-Z0-9_]/g, "_") || "company_brief",
        predicate: "company_description",
        typedValue: combinedText.slice(0, 500),
        confidence: 0.84,
        evidenceSnippet: combinedText.slice(0, 220),
      });
    }

    // Add knowledge_upsert_claim tool calls for high-confidence extracted facts
    for (const f of facts.slice(0, 3)) {
      toolCalls.push({
        id: `tc-${randomUUID().slice(0, 8)}`,
        name: "knowledge_upsert_claim",
        arguments: {
          tenantId: req.tenantId,
          subjectType: f.subjectType,
          subjectId: f.subjectId,
          predicate: f.predicate,
          typedValue: f.typedValue,
          confidence: f.confidence,
        },
        requiresApproval: false,
        summaryAr: `توثيق حقيقة (${f.predicate}): ${f.typedValue.slice(0, 60)}`,
      });
    }

    return {
      summaryAr: `تم تحليل مدخل (${req.inputType}) واستخراج ${facts.length} حقائق موثقة و${toolCalls.length} أوامر أدوات منظمة.`,
      facts,
      toolCalls,
    };
  }
}
