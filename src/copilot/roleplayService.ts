import { randomUUID } from "node:crypto";
import { FastInferenceDispatcher } from "../engine/fastGateway/fastDispatcher.js";
import { BillingUsage } from "../engine/fastGateway/types.js";
import type { ModelIntelligenceReport } from "../engine/fastGateway/modelIntelligenceService.js";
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
  _intelligence?: ModelIntelligenceReport;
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
    let modelIntelligence: ModelIntelligenceReport | undefined;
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
        modelIntelligence = live._intelligence;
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
      _intelligence: modelIntelligence,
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

  private static cleanFactString(raw: string): string {
    return raw
      .replace(/\[\s*الباقة\s*\|[^\]]+\]/gi, "")
      .replace(/\|\s*---+\s*\|/gi, "")
      .replace(/\*{1,3}(?:الرد الاحترافي|طبيعة النشاط|المنتج الرئيسي|الرؤية والرسالة|المقر وسوق العمليات|الإصدار|الغرض)\*{1,3}:?\s*/gi, "")
      .replace(/[*_#`[\]<>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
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
    _intelligence?: ModelIntelligenceReport;
  } | null> {
    const systemInstruction = [
      `You are the official customer-facing sales & support employee of company "${req.companyName || "منصة زمام"}" inside MADAR | ABOP Customer Roleplay Sandbox.`,
      `You are communicating via channel "${req.channel}" with a customer of persona "${req.customerPersona}".`,
      `Tone & Persona requirements:`,
      `- Speak in natural, highly persuasive, professional Arabic (Egyptian/Gulf business friendly).`,
      `- If customer is greeting ("السلام عليكم", "مرحبا"), greet warmly as a human sales representative and ask how to help.`,
      `- If customer asks about prices or subscriptions, state the concrete package names, prices, and features from the verified facts clearly and politely.`,
      `- NEVER output markdown tables, raw brackets, template placeholders, or tokens like "**الرد الاحترافي:**".`,
      `- Strictly ground your responses in the provided verified facts and owner rules.`,
      `Return strictly valid JSON: {"employeeReply":"...","citedFacts":["..."],"appliedRules":["..."],"needsEscalation":false,"confidence":0.95}`,
    ].join("\n");

    try {
      const res = await FastInferenceDispatcher.dispatch({
        model: req.model || "roleplay",
        tenantId: req.tenantId,
        mode: "roleplay",
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: promptText },
        ],
        response_format: { type: "json_object" },
        temperature: 0.3,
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
        confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.95,
        usage: res.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        billing: res.billing || {
          provider: "unknown",
          model_used: res.model,
          prompt_tokens: res.usage?.prompt_tokens || 0,
          completion_tokens: res.usage?.completion_tokens || 0,
          total_tokens: res.usage?.total_tokens || 0,
          actual_cost_usd: 0,
        },
        _intelligence: res._intelligence,
      };
    } catch (err: any) {
      console.warn("[Roleplay] tryLiveRoleplay failed, falling back to deterministic synthesis:", err?.message || err);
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
    const q = req.customerMessage.trim().toLowerCase();
    const company = req.companyName || "منصة زمام";
    const applied = rules.slice(-3);

    // 1. Handling Greetings Humanly
    const isGreeting =
      q.startsWith("سلام") ||
      q.startsWith("السلام") ||
      q.startsWith("مرحب") ||
      q.startsWith("اهلا") ||
      q.startsWith("أهلا") ||
      q.startsWith("صباح") ||
      q.startsWith("مساء") ||
      q === "hi" ||
      q === "hello";

    if (isGreeting) {
      const greetingReply =
        req.channel === "instagram"
          ? `أهلاً بك يا فندم! سعداء بتواصلك مع ${company} ✨ كيف نقدر نساعدك اليوم؟`
          : `وعليكم السلام ورحمة الله وبركاته! أهلاً بك يا فندم في ${company}. يسعدنا جداً خدمتك؛ كيف يمكننا مساعدتك اليوم؟`;

      return {
        employeeReply: greetingReply,
        citedFacts: [],
        appliedRules: applied,
        needsEscalation: false,
        confidence: 0.98,
      };
    }

    // 2. Handling Pricing & Subscription Queries
    const isPricing =
      q.includes("سعر") ||
      q.includes("أسعار") ||
      q.includes("اسعار") ||
      q.includes("اشتراك") ||
      q.includes("باقة") ||
      q.includes("بكم") ||
      q.includes("تكلف") ||
      q.includes("price");

    if (isPricing) {
      const priceFacts = facts
        .filter((f) => {
          const val = `${f.predicate} ${f.typedValue}`.toLowerCase();
          return (
            val.includes("باقة") ||
            val.includes("سعر") ||
            val.includes("شهري") ||
            val.includes("جنيه") ||
            val.includes("ريال") ||
            val.includes("مجانا")
          );
        })
        .map((f) => this.cleanFactString(f.typedValue))
        .filter((val) => val.length > 5 && !val.includes("الباقة |") && !val.includes("سعة المتدربين"));

      const cited = priceFacts.slice(0, 3);
      let pricingBody = "";

      if (cited.length > 0) {
        pricingBody = cited.map((line) => `• ${line}`).join("\n");
      } else {
        pricingBody = "• باقات اشتراك مرنة مصممة خصيصاً لتناسب احتياجات عملك بأعلى عائد استثماري.";
      }

      const reply = [
        `أهلاً بك يا فندم! بخصوص باقات الاشتراك والأسعار المعتمدة لدينا في ${company}:`,
        pricingBody,
        ...(applied.length > 0 ? [`(وفق توجيهنا المعتمد: ${applied[applied.length - 1]})`] : []),
        req.channel === "instagram"
          ? "تحب نفعّل لك فترة التجربة المجانية لتجرب بنفسك؟"
          : "هل تحب أن نوضح لك تفاصيل باقة معينة، أو نبدأ معك خطوات التفعيل فوراً؟",
      ].join("\n\n");

      return {
        employeeReply: reply,
        citedFacts: cited,
        appliedRules: applied,
        needsEscalation: false,
        confidence: 0.94,
      };
    }

    // 3. General Question Matching with Clean Facts
    const matchedFacts = facts
      .map((f) => ({
        predicate: f.predicate,
        cleanValue: this.cleanFactString(f.typedValue),
      }))
      .filter((f) => f.cleanValue.length > 8 && !f.cleanValue.includes("الباقة |"));

    const chosen = matchedFacts.slice(0, 2).map((f) => f.cleanValue);

    if (chosen.length === 0 && applied.length === 0) {
      return {
        employeeReply:
          `أهلاً بك يا فندم! للتأكد من إعطائك معلومة دقيقة ومعتمدة 100%، سأحوّل استفسارك مباشرة للمسؤول المختص وسأعود لك بالرد الرسمي فوراً.`,
        citedFacts: [],
        appliedRules: [],
        needsEscalation: true,
        confidence: 0.45,
      };
    }

    const intro =
      req.customerPersona === "angry"
        ? "نعتذر لك بشدة على أي إزعاج، وحقك علينا بالكامل."
        : req.customerPersona === "urgent"
          ? "أبشر، إليك التفاصيل المعتمدة فوراً:"
          : req.customerPersona === "warranty_seeker"
            ? "بكل وضوح، نلتزم بالشفافية الكاملة في الضمان والتعاقد:"
            : "أهلاً بك! يسعدنا توضيح كافة التفاصيل المعتمدة لدينا:";

    const factsText = chosen.join(" — ");
    const ruleTail = applied.length > 0 ? `\n(وفق توجيهنا: ${applied[applied.length - 1]})` : "";
    const channelHint =
      req.channel === "instagram"
        ? " هل تود أن نحجز لك الآن؟"
        : " هل تحب أن نبدأ التفعيل أو نرسل لك التفاصيل؟";

    return {
      employeeReply: `${intro} ${factsText}.${ruleTail}${channelHint}`.trim(),
      citedFacts: chosen,
      appliedRules: applied,
      needsEscalation: false,
      confidence: 0.91,
    };
  }
}
