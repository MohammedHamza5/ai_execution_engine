import { ProviderCandidate } from "./types.js";

export type ModelHealthStatus = "OPERATIONAL" | "DEGRADED" | "COOLDOWN" | "OUT_OF_SERVICE";

export type GenerationTier = "TIER_1_FLAGSHIP" | "TIER_2_BALANCED" | "TIER_3_LEGACY";

export interface ModelLivenessCard {
  provider: string;
  model: string;
  status: ModelHealthStatus;
  is_alive: boolean;
  consecutiveFailures: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  lastFailureReason?: string;
  latencyP95Ms?: number;
  cooldownUntil?: number;
}

export interface ModelCatalogEntry {
  provider: string;
  model: string;
  family: string;
  tier: GenerationTier;
  generation: number;
  is_latest_generation: boolean;
  has_superior_alternative: boolean;
  superior_model?: string;
  superior_provider?: string;
  supports_vision?: boolean;
  upgrade_rationale_ar: string;
  upgrade_rationale_en: string;
}

export interface ModelCurrencyAnalysis {
  modelRequested: string;
  provider: string;
  family: string;
  tier: GenerationTier;
  generation?: number;
  is_latest_generation: boolean;
  has_superior_alternative: boolean;
  superior_model?: string;
  superior_provider?: string;
  upgrade_rationale_ar: string;
  upgrade_rationale_en: string;
}

export interface ModelIntelligenceReport {
  liveness: {
    status: ModelHealthStatus;
    is_alive: boolean;
    latency_ms: number;
    consecutive_failures: number;
    circuit_state: "CLOSED" | "OPEN" | "HALF_OPEN";
  };
  currency: {
    model_requested: string;
    model_dispatched: string;
    provider_dispatched: string;
    tier: GenerationTier;
    is_latest_generation: boolean;
    has_superior_alternative: boolean;
    auto_upgraded: boolean;
    superior_alternative?: string;
    upgrade_note_ar?: string;
    upgrade_note_en?: string;
  };
}

export const MODEL_GENERATION_CATALOG: ModelCatalogEntry[] = [
  // --- Groq LPU Fleet ---
  {
    provider: "groq",
    model: "meta-llama/llama-4-scout-17b-16e-instruct",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 4.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الجيل الرابع الرائد Llama 4 Scout متعدد الوسائط (نصوص + صور) بسرعة فائقة على معالجات Groq LPU.",
    upgrade_rationale_en: "Natively multimodal Llama 4 Scout MoE flagship on Groq LPU supporting ultra-fast vision and structured JSON.",
  },
  {
    provider: "groq",
    model: "llama-3.3-70b-versatile",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.3,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "الجيل الأحدث والأقوى من عائلة Llama (70B) على معالجات Groq LPU بسرعة فائقة واستدلال عربي متقدم ونافذة 128k.",
    upgrade_rationale_en: "Flagship Llama 3.3 70B parameter model on Groq LPU with sub-second latency, superior Arabic reasoning, and 128k context.",
  },
  {
    provider: "groq",
    model: "llama-3.1-8b-instant",
    family: "llama",
    tier: "TIER_2_BALANCED",
    generation: 3.1,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "llama-3.3-70b-versatile",
    superior_provider: "groq",
    upgrade_rationale_ar: "موديل 8B للمهام الدقيقة السريعة؛ يوجد موديل أحدث وأقوى منه (llama-3.3-70b-versatile) لاستدلال أعمق.",
    upgrade_rationale_en: "Ultra-fast 8B micro-task model; a newer and superior flagship (llama-3.3-70b-versatile) is available for deep reasoning.",
  },
  {
    provider: "groq",
    model: "llama-3-70b-8192",
    family: "llama",
    tier: "TIER_3_LEGACY",
    generation: 3.0,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "llama-3.3-70b-versatile",
    superior_provider: "groq",
    upgrade_rationale_ar: "جيل قديم (Llama 3 70B)؛ تم استبداله بالجيل الأحدث والأقوى llama-3.3-70b-versatile.",
    upgrade_rationale_en: "Legacy Llama 3 70B; superseded by the newer and more capable llama-3.3-70b-versatile.",
  },
  {
    provider: "groq",
    model: "llama-3-8b-8192",
    family: "llama",
    tier: "TIER_3_LEGACY",
    generation: 3.0,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "llama-3.3-70b-versatile",
    superior_provider: "groq",
    upgrade_rationale_ar: "جيل قديم (Llama 3 8B)؛ تم استبداله بالأحدث والأقوى llama-3.3-70b-versatile أو llama-3.1-8b-instant.",
    upgrade_rationale_en: "Legacy Llama 3 8B; superseded by llama-3.3-70b-versatile.",
  },
  {
    provider: "groq",
    model: "mixtral-8x7b-32768",
    family: "mixtral",
    tier: "TIER_3_LEGACY",
    generation: 1.0,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "llama-3.3-70b-versatile",
    superior_provider: "groq",
    upgrade_rationale_ar: "موديل قديم؛ يتوفر الأحدث والأقوى منه llama-3.3-70b-versatile بكفاءة لغوية أعلى.",
    upgrade_rationale_en: "Legacy Mixtral model; llama-3.3-70b-versatile offers superior reasoning and Arabic fluency.",
  },

  // --- Google DeepMind Gemini Fleet ---
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 2.5,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الجيل الرائد Gemini 2.5 Flash بدعم أصلي للرؤية الحاسوبية والـ JSON المنظم والاستدلال العربي ونافذة 1M.",
    upgrade_rationale_en: "Production Gemini 2.5 Flash flagship with native vision, structured JSON output, configurable thinking, and 1M context.",
  },
  {
    provider: "gemini",
    model: "gemini-2.5-flash-lite",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 2.5,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "إصدار Gemini 2.5 Flash-Lite فائق السرعة للمهام اللحظية وتصنيف المراجعات.",
    upgrade_rationale_en: "Ultra-low latency Gemini 2.5 Flash-Lite model for high-frequency micro-tasks and multimodal intake.",
  },
  {
    provider: "gemini",
    model: "gemini-flash-latest",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 2.5,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "أحدث إصدار فلاش رائد من Google مع نافذة سياق ضخمة 1M ودعم كامل للوسائط المتعددة.",
    upgrade_rationale_en: "Latest production Gemini Flash flagship with 1M context window and multimodal support.",
  },
  {
    provider: "gemini",
    model: "gemini-2.0-flash",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 2.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الجيل الثاني الرائد من Gemini Flash: سرعة استجابة فائقة واستدلال منطقي قوي.",
    upgrade_rationale_en: "Next-gen Gemini 2.0 Flash: ultra-low latency with superior tool-calling and reasoning.",
  },
  {
    provider: "gemini",
    model: "gemini-1.5-flash",
    family: "gemini",
    tier: "TIER_2_BALANCED",
    generation: 1.5,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "gemini-flash-latest",
    superior_provider: "gemini",
    upgrade_rationale_ar: "الجيل السابق من Gemini Flash؛ يتوفر الجيل الأحدث والأقوى gemini-flash-latest / gemini-2.5-flash.",
    upgrade_rationale_en: "Previous generation Gemini 1.5 Flash; superseded by gemini-flash-latest and gemini-2.5-flash.",
  },
  {
    provider: "gemini",
    model: "gemini-1.5-pro",
    family: "gemini",
    tier: "TIER_2_BALANCED",
    generation: 1.5,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "gemini-flash-latest",
    superior_provider: "gemini",
    upgrade_rationale_ar: "إصدار 1.5 Pro السابق؛ الجيل الأحدث gemini-flash-latest يتفوق في السرعة والتكلفة مع دقة مماثلة.",
    upgrade_rationale_en: "Gemini 1.5 Pro legacy generation; gemini-flash-latest delivers comparable accuracy with 5x throughput.",
  },

  // --- OpenRouter Multi-Provider Fleet ---
  {
    provider: "openrouter",
    model: "openrouter/free",
    family: "openrouter-router",
    tier: "TIER_1_FLAGSHIP",
    generation: 2.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الموجّه الذكي المجاني الرسمي في OpenRouter مع اختيار تلقائي للموديلات الداعمة للصور والنصوص.",
    upgrade_rationale_en: "Official capability-aware OpenRouter free auto-router supporting vision and frontier text models.",
  },
  {
    provider: "openrouter",
    model: "meta-llama/llama-3.3-70b-instruct",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.3,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "الجيل الأحدث 70B Instruct عبر OpenRouter بأعلى موثوقية وجودة استدلال.",
    upgrade_rationale_en: "Frontier Llama 3.3 70B Instruct via OpenRouter with top-tier reasoning and reliability.",
  },
  {
    provider: "openrouter",
    model: "deepseek/deepseek-r1:free",
    family: "deepseek",
    tier: "TIER_1_FLAGSHIP",
    generation: 1.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج الاستدلال المتعمق الرائد DeepSeek R1 للمسائل المعقدة والتشخيص الجذري.",
    upgrade_rationale_en: "DeepSeek R1 frontier reasoning model for complex diagnostic and analytical tasks.",
  },

  // --- Cloudflare Workers AI Fleet ---
  {
    provider: "cloudflare",
    model: "@cf/meta/llama-4-scout-17b-16e-instruct",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 4.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الجيل الرابع Llama 4 Scout متعدد الوسائط على شبكة Cloudflare Edge العالمية.",
    upgrade_rationale_en: "Cloudflare Edge multimodal Llama 4 Scout 17B-16E flagship model.",
  },
  {
    provider: "cloudflare",
    model: "@cf/meta/llama-3.2-11b-vision-instruct",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.2,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "نموذج الرؤية الحاسوبية Llama 3.2 11B Vision على Cloudflare Edge.",
    upgrade_rationale_en: "Cloudflare Edge Llama 3.2 11B Vision model for resilient image understanding.",
  },
  {
    provider: "cloudflare",
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.3,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "الجيل الأحدث 70B على شبكة Cloudflare Edge العالمية بتسريع FP8.",
    upgrade_rationale_en: "Cloudflare Edge FP8-accelerated Llama 3.3 70B flagship model.",
  },
  {
    provider: "cloudflare",
    model: "@cf/meta/llama-3.1-8b-instruct",
    family: "llama",
    tier: "TIER_2_BALANCED",
    generation: 3.1,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    superior_provider: "cloudflare",
    upgrade_rationale_ar: "موديل 8B على Edge؛ يتوفر الأقوى منه @cf/meta/llama-3.3-70b-instruct-fp8-fast.",
    upgrade_rationale_en: "Edge 8B model; superior 70B model @cf/meta/llama-3.3-70b-instruct-fp8-fast is available.",
  },
];

export class ModelIntelligenceService {
  private static instance: ModelIntelligenceService;
  private readonly livenessCards: Map<string, ModelLivenessCard> = new Map();
  private readonly failureThreshold: number = 3;
  private readonly baseCooldownMs: number = 60_000;
  private readonly outOfServiceDurationMs: number = 3_600_000;

  private constructor() {
    this.initLivenessRegistry();
  }

  public static getInstance(): ModelIntelligenceService {
    if (!ModelIntelligenceService.instance) {
      ModelIntelligenceService.instance = new ModelIntelligenceService();
    }
    return ModelIntelligenceService.instance;
  }

  private cardKey(provider: string, model: string): string {
    return `${provider.toLowerCase().trim()}:${model.toLowerCase().trim()}`;
  }

  private initLivenessRegistry(): void {
    for (const entry of MODEL_GENERATION_CATALOG) {
      const key = this.cardKey(entry.provider, entry.model);
      this.livenessCards.set(key, {
        provider: entry.provider,
        model: entry.model,
        status: "OPERATIONAL",
        is_alive: true,
        consecutiveFailures: 0,
        lastSuccessAt: new Date().toISOString(),
        latencyP95Ms: 250,
      });
    }
  }

  public isModelHealthy(provider: string, model: string): boolean {
    const key = this.cardKey(provider, model);
    const card = this.livenessCards.get(key);
    if (!card) return true;

    if (card.status === "OUT_OF_SERVICE") {
      if (card.cooldownUntil && Date.now() >= card.cooldownUntil) {
        card.status = "DEGRADED";
        return true;
      }
      return false;
    }

    if (card.status === "COOLDOWN") {
      if (card.cooldownUntil && Date.now() < card.cooldownUntil) {
        return false;
      }
      card.status = "OPERATIONAL";
    }

    return true;
  }

  public recordSuccess(provider: string, model: string, latencyMs: number): void {
    const key = this.cardKey(provider, model);
    const nowIso = new Date().toISOString();
    const existing = this.livenessCards.get(key);

    const prevLatency = existing?.latencyP95Ms ?? latencyMs;
    const smoothedLatency = Math.round(prevLatency * 0.7 + latencyMs * 0.3);

    this.livenessCards.set(key, {
      provider,
      model,
      status: "OPERATIONAL",
      is_alive: true,
      consecutiveFailures: 0,
      lastSuccessAt: nowIso,
      latencyP95Ms: smoothedLatency,
      cooldownUntil: undefined,
    });
  }

  public recordFailure(provider: string, model: string, error: any, latencyMs?: number): void {
    const key = this.cardKey(provider, model);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const errMsg = String(error?.message || error || "").toLowerCase();
    const errCode = String(error?.status || error?.statusCode || error?.code || "");

    const existing = this.livenessCards.get(key) || {
      provider,
      model,
      status: "OPERATIONAL" as ModelHealthStatus,
      is_alive: true,
      consecutiveFailures: 0,
    };

    const newFailures = existing.consecutiveFailures + 1;
    let newStatus: ModelHealthStatus = "DEGRADED";
    let cooldownUntil: number | undefined;

    if (
      errMsg.includes("not found") ||
      errMsg.includes("does not exist") ||
      errMsg.includes("deprecated") ||
      errMsg.includes("decommissioned") ||
      errCode === "404"
    ) {
      newStatus = "OUT_OF_SERVICE";
      cooldownUntil = now + this.outOfServiceDurationMs;
    } else if (
      errMsg.includes("rate") ||
      errMsg.includes("429") ||
      errMsg.includes("quota") ||
      errMsg.includes("tokens per minute") ||
      errMsg.includes("requests per minute") ||
      errCode === "429"
    ) {
      newStatus = "COOLDOWN";
      const backoffMultiplier = Math.pow(2, Math.min(newFailures - 1, 4));
      cooldownUntil = now + this.baseCooldownMs * backoffMultiplier;
    } else if (newFailures >= this.failureThreshold) {
      newStatus = "OUT_OF_SERVICE";
      cooldownUntil = now + 5 * 60_000;
    } else {
      newStatus = "DEGRADED";
    }

    this.livenessCards.set(key, {
      provider,
      model,
      status: newStatus,
      is_alive: newStatus !== "OUT_OF_SERVICE",
      consecutiveFailures: newFailures,
      lastFailureAt: nowIso,
      lastFailureReason: errMsg.slice(0, 200),
      latencyP95Ms: latencyMs ?? existing.latencyP95Ms,
      cooldownUntil,
    });
  }

  public getLivenessCard(provider: string, model: string): ModelLivenessCard {
    const key = this.cardKey(provider, model);
    const card = this.livenessCards.get(key);
    if (card) return card;

    return {
      provider,
      model,
      status: "OPERATIONAL",
      is_alive: true,
      consecutiveFailures: 0,
    };
  }

  public getAllLivenessCards(): ModelLivenessCard[] {
    return Array.from(this.livenessCards.values());
  }

  public analyzeCurrency(modelRequested: string, providerHint?: string): ModelCurrencyAnalysis {
    const cleanModel = modelRequested.toLowerCase().trim();
    const prov = providerHint?.toLowerCase().trim();

    let match = MODEL_GENERATION_CATALOG.find((entry) => {
      const modelMatch = entry.model.toLowerCase() === cleanModel;
      return prov ? modelMatch && entry.provider.toLowerCase() === prov : modelMatch;
    });

    if (!match) {
      if (cleanModel.includes("llama-4-scout")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "meta-llama/llama-4-scout-17b-16e-instruct");
      } else if (cleanModel.includes("llama-3.3") || cleanModel.includes("70b")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "llama-3.3-70b-versatile");
      } else if (cleanModel.includes("llama-3.1") || cleanModel.includes("8b")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "llama-3.1-8b-instant");
      } else if (cleanModel.includes("gemini") && (cleanModel.includes("flash") || cleanModel.includes("2."))) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "gemini-2.5-flash");
      } else if (cleanModel.includes("deepseek")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "deepseek/deepseek-r1:free");
      }
    }

    if (match) {
      return {
        modelRequested,
        provider: match.provider,
        family: match.family,
        tier: match.tier,
        generation: match.generation,
        is_latest_generation: match.is_latest_generation,
        has_superior_alternative: match.has_superior_alternative,
        superior_model: match.superior_model,
        superior_provider: match.superior_provider,
        upgrade_rationale_ar: match.upgrade_rationale_ar,
        upgrade_rationale_en: match.upgrade_rationale_en,
      };
    }

    return {
      modelRequested,
      provider: prov || "generic",
      family: "unknown",
      tier: "TIER_2_BALANCED",
      is_latest_generation: true,
      has_superior_alternative: false,
      upgrade_rationale_ar: "الموديل مستقر ويعمل ضمن الأسطول المعتمد.",
      upgrade_rationale_en: "Model is operational within the verified fleet.",
    };
  }

  public resolveAutoUpgrade(
    candidate: ProviderCandidate,
    forceUpgrade: boolean = true
  ): {
    candidate: ProviderCandidate;
    autoUpgraded: boolean;
    upgradeNoteAr?: string;
    upgradeNoteEn?: string;
  } {
    if (candidate.preserveModel) {
      return { candidate, autoUpgraded: false };
    }

    // Sanitize hallucinated or invalid slugs like 'qwen/qwen3.8-27b' on Groq
    if (candidate.provider === "groq" && candidate.model.includes("qwen")) {
      return {
        candidate: { ...candidate, model: "llama-3.3-70b-versatile" },
        autoUpgraded: true,
        upgradeNoteAr: "تم تصحيح وترقية الموديل تلقائياً إلى الرائد llama-3.3-70b-versatile لضمان أعلى جودة استدلال عربي.",
        upgradeNoteEn: "Auto-upgraded to frontier flagship llama-3.3-70b-versatile for superior Arabic reasoning.",
      };
    }

    const currency = this.analyzeCurrency(candidate.model, candidate.provider);

    if (forceUpgrade && currency.has_superior_alternative && currency.superior_model) {
      const superiorProvider = currency.superior_provider || candidate.provider;
      return {
        candidate: {
          ...candidate,
          provider: superiorProvider,
          model: currency.superior_model,
        },
        autoUpgraded: true,
        upgradeNoteAr: currency.upgrade_rationale_ar,
        upgradeNoteEn: currency.upgrade_rationale_en,
      };
    }

    return {
      candidate,
      autoUpgraded: false,
    };
  }

  public buildIntelligenceReport(params: {
    modelRequested: string;
    candidate: ProviderCandidate;
    latencyMs: number;
    autoUpgraded: boolean;
    upgradeNoteAr?: string;
    upgradeNoteEn?: string;
  }): ModelIntelligenceReport {
    const card = this.getLivenessCard(params.candidate.provider, params.candidate.model);
    const currency = this.analyzeCurrency(params.candidate.model, params.candidate.provider);
    const circuitState =
      card.status === "OUT_OF_SERVICE" ? "OPEN" : card.status === "COOLDOWN" ? "HALF_OPEN" : "CLOSED";

    return {
      liveness: {
        status: card.status,
        is_alive: card.is_alive,
        latency_ms: params.latencyMs,
        consecutive_failures: card.consecutiveFailures,
        circuit_state: circuitState,
      },
      currency: {
        model_requested: params.modelRequested,
        model_dispatched: params.candidate.model,
        provider_dispatched: params.candidate.provider,
        tier: currency.tier,
        is_latest_generation: currency.is_latest_generation,
        has_superior_alternative: currency.has_superior_alternative,
        auto_upgraded: params.autoUpgraded,
        superior_alternative: currency.superior_model,
        upgrade_note_ar: params.upgradeNoteAr,
        upgrade_note_en: params.upgradeNoteEn,
      },
    };
  }
}

export const modelIntelligenceService = ModelIntelligenceService.getInstance();
