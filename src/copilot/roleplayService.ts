import { randomUUID } from "node:crypto";
import { FastInferenceDispatcher } from "../engine/fastGateway/fastDispatcher.js";
import { BillingUsage } from "../engine/fastGateway/types.js";
import { embeddingsDispatcher } from "../engine/fastGateway/embeddingsDispatcher.js";
import { vectorMemory } from "../memory/vectorMemory.js";
import {
  GroundedFactInput,
  RoleplayFeedbackRequest,
  RoleplayTurnRequest,
  StructuredToolCall,
} from "../domain/copilot/types.js";

export interface RoleplayTurnResult {
  tenantId: string;
  sessionId: string;
  channel: string;
  customerPersona: string;
  employeeReply: string;
  citedFacts: string[];
  appliedRules: string[];
  needsEscalation: boolean;
  confidence: number;
  usedLiveAi: boolean;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  billing: BillingUsage;
}

export interface RoleplayFeedbackResult {
  tenantId: string;
  sessionId: string;
  learnedRule: string;
  memoryRecordId: string;
  toolCall: StructuredToolCall;
  regeneratedTurn: RoleplayTurnResult;
}

const CHANNEL_STYLE_AR: Record<string, string> = {
  whatsapp: "رد عبر واتساب بأسلوب ودود، عملي، ومباشر مع نقاط قصيرة واضحة.",
  instagram: "رد عبر رسائل إنستجرام بأسلوب عصري مختصر ومحفّز لاتخاذ خطوة.",
  web_chat: "رد عبر الشات المباشر للموقع باحترافية وتفصيل منظم.",
};

const PERSONA_GUIDANCE_AR: Record<string, string> = {
  price_hesitant: "العميل متردد في السعر؛ أبرز القيمة والعائد ووضح أي باقة مرنة أو ضمان متاح دون تقديم خصم غير مصرح.",
  urgent: "العميل مستعجل؛ قدّم الخلاصة ومدة التفعيل/التنفيذ مباشرة في أول سطر.",
  warranty_seeker: "العميل يسأل عن الضمان والموثوقية؛ استشهد بسياسة الضمان والاسترجاع المعتمدة حرفياً.",
  angry: "العميل منزعج؛ ابدأ بالاعتذار والاحتواء ثم قدّم حلاً عملياً فورياً أو صعّد للمالك عند اللزوم.",
  custom: "تعامل مع العميل وفق سياق رسالته مع الالتزام الصارم بالحقائق المعتمدة.",
};

export class RoleplayService {
  public static async simulateTurn(req: RoleplayTurnRequest): Promise<RoleplayTurnResult> {
    const sessionId = req.sessionId || `rp-${randomUUID().slice(0, 8)}`;
    const tenantPrefix = req.tenantId.toLowerCase();
    const knowledgeNs = `tenant:${tenantPrefix}:business_knowledge`;
    const rulesNs = `tenant:${tenantPrefix}:roleplay_rules`;

    // Retrieve strictly tenant-isolated knowledge & learned rules
    const recalledKnowledge: string[] = [];
    const recalledRules: string[] = [];
    try {
      const emb = await embeddingsDispatcher.getEmbeddings(req.customerMessage);
      const qVec = emb.embeddings[0];
      const kMatches = await vectorMemory.search(knowledgeNs, qVec, 5, 0.0);
      for (const m of kMatches) recalledKnowledge.push(m.content);
      const rMatches = await vectorMemory.search(rulesNs, qVec, 6, -1.0);
      for (const m of rMatches) recalledRules.push(m.content);
    } catch {
      // Non-blocking in offline mode
    }

    // Combine explicit grounded facts & rules supplied by abop_server
    const combinedFacts: GroundedFactInput[] = [...(req.groundedFacts || [])];
    for (const k of recalledKnowledge) {
      combinedFacts.push({ predicate: "memory_fact", typedValue: k, confidence: 0.9 });
    }

    const combinedRules = Array.from(
      new Set([...(req.learnedRules || []), ...recalledRules].map((r) => r.trim()).filter(Boolean))
    );

    const promptText = [
      `الشركة: ${req.companyName || "الشركة المعتمدة"}`,
      `القناة: ${req.channel} (${CHANNEL_STYLE_AR[req.channel] || CHANNEL_STYLE_AR.whatsapp})`,
      `شخصية العميل: ${req.customerPersona} (${req.customPersonaNote || PERSONA_GUIDANCE_AR[req.customerPersona] || ""})`,
      `الحقائق المعتمدة للشركة فقط:\n${combinedFacts.map((f, i) => `[F${i + 1}] (${f.predicate}): ${f.typedValue}`).join("\n") || "لا توجد حقائق كافية بعد."}`,
      `القواعد والتصحيحات المعتمدة من المالك:\n${combinedRules.map((r, i) => `[R${i + 1}] ${r}`).join("\n") || "لا توجد قواعد إضافية بعد."}`,
      `رسالة العميل:\n${req.customerMessage}`,
    ].join("\n\n");

    let usedLiveAi = false;
    let employeeReply = "";
    let citedFacts: string[] = [];
    let appliedRules: string[] = [];
    let needsEscalation = false;
    let confidence = 0.88;
    let usage = {
      prompt_tokens: Math.ceil(promptText.length / 4),
      completion_tokens: 0,
      total_tokens: Math.ceil(promptText.length / 4),
    };
    let billing: BillingUsage = {
      provider: "deterministic-roleplay",
      model_used: "madar-abop-roleplay-v1",
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: 0,
      total_tokens: usage.total_tokens,
      actual_cost_usd: 0,
    };

    if (!req.useDeterministicFallbackOnly) {
      const live = await this.tryLiveRoleplay(req, promptText);
      if (live) {
        usedLiveAi = true;
        employeeReply = live.employeeReply;
        citedFacts = live.citedFacts;
        appliedRules = live.appliedRules;
        needsEscalation = live.needsEscalation;
        confidence = live.confidence;
        usage = live.usage;
        billing = live.billing;
      }
    }

    if (!employeeReply) {
      const synth = this.synthesizeGroundedReply(req, combinedFacts, combinedRules);
      employeeReply = synth.employeeReply;
      citedFacts = synth.citedFacts;
      appliedRules = synth.appliedRules;
      needsEscalation = synth.needsEscalation;
      confidence = synth.confidence;
      usage.completion_tokens = Math.ceil(employeeReply.length / 4);
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      billing = {
        ...billing,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
      };
    }

    return {
      tenantId: req.tenantId,
      sessionId,
      channel: req.channel,
      customerPersona: req.customerPersona,
      employeeReply,
      citedFacts,
      appliedRules,
      needsEscalation,
      confidence,
      usedLiveAi,
      usage,
      billing,
    };
  }

  public static async learnFromFeedback(req: RoleplayFeedbackRequest): Promise<RoleplayFeedbackResult> {
    const sessionId = req.sessionId || `rp-${randomUUID().slice(0, 8)}`;
    const feedback = req.correctionFeedback.trim();
    const learnedRule = this.normalizeCorrectionRule(feedback, req.channel);
    const rulesNs = `tenant:${req.tenantId.toLowerCase()}:roleplay_rules`;

    const emb = await embeddingsDispatcher.getEmbeddings(learnedRule);
    const stored = await vectorMemory.store(rulesNs, learnedRule, emb.embeddings[0], {
      tenantId: req.tenantId,
      channel: req.channel,
      customerPersona: req.customerPersona,
      customerMessage: req.customerMessage,
      previousReply: req.previousReply,
      source: "owner_roleplay_feedback",
    });

    const toolCall: StructuredToolCall = {
      id: `tc-${randomUUID().slice(0, 8)}`,
      name: "roleplay_learn_rule",
      arguments: {
        tenantId: req.tenantId,
        channel: req.channel,
        ruleText: learnedRule,
        memoryRecordId: stored.id,
        triggerQuestion: req.customerMessage,
      },
      requiresApproval: false,
      summaryAr: `تثبيت قاعدة تدريب جديدة: ${learnedRule}`,
    };

    const regeneratedTurn = await this.simulateTurn({
      tenantId: req.tenantId,
      sessionId,
      channel: req.channel,
      customerPersona: req.customerPersona,
      customerMessage: req.customerMessage,
      groundedFacts: req.groundedFacts,
      learnedRules: [...(req.learnedRules || []), learnedRule],
      companyName: req.companyName,
      model: req.model,
      useDeterministicFallbackOnly: req.useDeterministicFallbackOnly,
    });

    return {
      tenantId: req.tenantId,
      sessionId,
      learnedRule,
      memoryRecordId: stored.id,
      toolCall,
      regeneratedTurn,
    };
  }

  private static normalizeCorrectionRule(feedback: string, channel: string): string {
    const clean = feedback.replace(/\s+/g, " ").trim();
    if (clean.startsWith("قاعدة:") || clean.startsWith("التزم")) {
      return clean;
    }
    return `قاعدة (${channel}): ${clean}`;
  }

  private static async tryLiveRoleplay(
    req: RoleplayTurnRequest,
    promptText: string
  ): Promise<{
    employeeReply: string;
    citedFacts: string[];
    appliedRules: string[];
    needsEscalation: boolean;
    confidence: number;
    usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    billing: BillingUsage;
  } | null> {
    const systemInstruction = [
      `You are the official customer-facing employee of tenant "${req.tenantId}" inside MADAR | ABOP Customer Roleplay Sandbox.`,
      `Reply in Arabic strictly grounded in the provided verified facts and owner-approved behavioral rules.`,
      `If a concrete price or policy is missing from the facts, set "needsEscalation": true instead of guessing.`,
      `Return valid JSON: {"employeeReply":"...","citedFacts":["..."],"appliedRules":["..."],"needsEscalation":false,"confidence":0.92}`,
    ].join("\n");

    try {
      const res = await FastInferenceDispatcher.dispatch({
        model: req.model || "auto",
        tenantId: req.tenantId,
        mode: "roleplay",
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: promptText },
        ],
        response_format: { type: "json_object" },
        temperature: 0.25,
      });

      const parsed = JSON.parse(res.choices[0]?.message.content || "{}");
      if (!parsed || typeof parsed.employeeReply !== "string" || !parsed.employeeReply.trim()) {
        return null;
      }

      return {
        employeeReply: parsed.employeeReply.trim(),
        citedFacts: Array.isArray(parsed.citedFacts) ? parsed.citedFacts.map(String) : [],
        appliedRules: Array.isArray(parsed.appliedRules) ? parsed.appliedRules.map(String) : [],
        needsEscalation: Boolean(parsed.needsEscalation),
        confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.9,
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

  private static synthesizeGroundedReply(
    req: RoleplayTurnRequest,
    facts: GroundedFactInput[],
    rules: string[]
  ): {
    employeeReply: string;
    citedFacts: string[];
    appliedRules: string[];
    needsEscalation: boolean;
    confidence: number;
  } {
    const q = req.customerMessage.toLowerCase();
    const matchedFacts = facts.filter((f) => {
      const val = `${f.predicate} ${f.typedValue}`.toLowerCase();
      if (q.includes("سعر") || q.includes("بكم") || q.includes("تكلف") || q.includes("price")) {
        return val.includes("price") || val.includes("سعر") || val.includes("ريال") || val.includes("جنيه");
      }
      if (q.includes("ضمان") || q.includes("استرجاع") || q.includes("warranty") || q.includes("refund")) {
        return val.includes("refund") || val.includes("warranty") || val.includes("ضمان") || val.includes("استرجاع");
      }
      if (q.includes("توصيل") || q.includes("متى") || q.includes("الرياض") || q.includes("جدة") || q.includes("موعد")) {
        return val.includes("delivery") || val.includes("coverage") || val.includes("توصيل") || val.includes("الرياض") || val.includes("ساعة");
      }
      return true;
    });

    const chosenFacts = (matchedFacts.length > 0 ? matchedFacts : facts.slice(0, 2)).map(
      (f) => f.typedValue
    );
    const applied = rules.slice(-3);

    if (chosenFacts.length === 0 && applied.length === 0) {
      return {
        employeeReply:
          "أهلاً بك! للتأكد من إعطائك معلومة دقيقة ومعتمدة 100%، سأحوّل استفسارك مباشرة للمسؤول المختص وسأعود لك بالرد الرسمي فوراً.",
        citedFacts: [],
        appliedRules: [],
        needsEscalation: true,
        confidence: 0.45,
      };
    }

    const intro =
      req.customerPersona === "angry"
        ? "نعتذر بشدة عن أي إزعاج، وحقك علينا بالكامل."
        : req.customerPersona === "urgent"
          ? "أبشر، إليك التفاصيل المعتمدة فوراً:"
          : req.customerPersona === "price_hesitant"
            ? "أهلاً بك! نوضح لك القيمة الفعلية والتفاصيل المعتمدة:"
            : "أهلاً بك يسعدنا خدمتك! هذه التفاصيل المعتمدة لدينا:";

    const factLines = chosenFacts.slice(0, 2).join(" — ");
    const ruleTail = applied.length > 0 ? `\n(${applied[applied.length - 1]})` : "";
    const channelHint =
      req.channel === "instagram"
        ? " هل تود أن نحجز لك الآن؟"
        : " هل تحب أن نبدأ التفعيل أو نرسل لك التفاصيل؟";

    return {
      employeeReply: `${intro} ${factLines}${ruleTail}${channelHint}`.trim(),
      citedFacts: chosenFacts.slice(0, 3),
      appliedRules: applied,
      needsEscalation: false,
      confidence: 0.91,
    };
  }
}
