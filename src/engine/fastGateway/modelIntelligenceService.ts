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

/**
 * Sovereign Model Hierarchy & Generation Catalog
 * Maps each model family to its generation rank, capability tier, and superior alternatives.
 */
export const MODEL_GENERATION_CATALOG: ModelCatalogEntry[] = [
  // --- Groq LPU Fleet ---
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
    model: "gemini-flash-latest",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 2.5,
    is_latest_generation: true,
    has_superior_alternative: false,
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
    upgrade_rationale_ar: "الجيل السابق من Gemini Flash؛ يتوفر الجيل الأحدث والأقوى gemini-flash-latest / gemini-2.0-flash.",
    upgrade_rationale_en: "Previous generation Gemini 1.5 Flash; superseded by gemini-flash-latest and gemini-2.0-flash.",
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
    upgrade_rationale_ar: "موديل 8B الحافي على Edge؛ يتوفر الأقوى منه @cf/meta/llama-3.3-70b-instruct-fp8-fast.",
    upgrade_rationale_en: "Edge 8B model; superior 70B model @cf/meta/llama-3.3-70b-instruct-fp8-fast is available.",
  },
];

/**
 * ModelIntelligenceService
 * Dual-Engine System:
 * 1. ModelLivenessWatcher: Real-time health, out-of-service detection, and instant failover circuit breaker.
 * 2. ModelCurrencyAdvisor: Generation taxonomy, frontier comparison, and intelligent auto-upgrade advisory.
 */
export class ModelIntelligenceService {
  private static instance: ModelIntelligenceService;
  private readonly livenessCards: Map<string, ModelLivenessCard> = new Map();
  private readonly failureThreshold: number = 3;
  private readonly baseCooldownMs: number = 60_000; // 60s
  private readonly outOfServiceDurationMs: number = 3_600_000; // 1 hr for permanent errors (404/deprecated)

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

  // ============================================================
  // ENGINE 1: Model Liveness Watcher & Circuit Breaker
  // ============================================================

  /**
   * Checks if a model candidate is currently healthy and operational.
   * If it is marked OUT_OF_SERVICE or in COOLDOWN, returns false immediately (0ms waste).
   */
  public isModelHealthy(provider: string, model: string): boolean {
    const key = this.cardKey(provider, model);
    const card = this.livenessCards.get(key);
    if (!card) return true; // Unknown models default to optimistic try

    if (card.status === "OUT_OF_SERVICE") {
      // Check if out-of-service TTL has expired
      if (card.cooldownUntil && Date.now() >= card.cooldownUntil) {
        card.status = "DEGRADED"; // Transition to probe / half-open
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

  /**
   * Records a successful completion from a model.
   * Confirms liveness, updates latency, and resets circuit breaker.
   */
  public recordSuccess(provider: string, model: string, latencyMs: number): void {
    const key = this.cardKey(provider, model);
    const nowIso = new Date().toISOString();
    const existing = this.livenessCards.get(key);

    const prevLatency = existing?.latencyP95Ms ?? latencyMs;
    // Exponential smoothing for latency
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

  /**
   * Records an execution failure for a model.
   * Detects 404/deprecated (OUT_OF_SERVICE), 429/quota (COOLDOWN), or consecutive 5xx (DEGRADED/OUT_OF_SERVICE).
   */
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

    // 1. Model Not Found, Deprecated, or Retired (Permanent / High-TTL Failure)
    if (
      errMsg.includes("not found") ||
      errMsg.includes("does not exist") ||
      errMsg.includes("deprecated") ||
      errMsg.includes("decommissioned") ||
      errCode === "404"
    ) {
      newStatus = "OUT_OF_SERVICE";
      cooldownUntil = now + this.outOfServiceDurationMs;
    }
    // 2. Rate Limit, Quota Exhaustion, or Concurrency Throttling (Temporary Cooldown)
    else if (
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
    }
    // 3. Consecutive 5xx Server Errors or Timeouts
    else if (newFailures >= this.failureThreshold) {
      newStatus = "OUT_OF_SERVICE";
      cooldownUntil = now + 5 * 60_000; // 5 min cooldown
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

  /**
   * Retrieves the current liveness card for a model.
   */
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

  /**
   * Retrieves all registered model liveness cards across the fleet.
   */
  public getAllLivenessCards(): ModelLivenessCard[] {
    return Array.from(this.livenessCards.values());
  }

  // ============================================================
  // ENGINE 2: Model Currency & Superiority Benchmark
  // ============================================================

  /**
   * Analyzes the currency, generation rank, and superiority benchmark for a model request.
   */
  public analyzeCurrency(modelRequested: string, providerHint?: string): ModelCurrencyAnalysis {
    const cleanModel = modelRequested.toLowerCase().trim();
    const prov = providerHint?.toLowerCase().trim();

    // 1. Direct catalog lookup
    let match = MODEL_GENERATION_CATALOG.find((entry) => {
      const modelMatch = entry.model.toLowerCase() === cleanModel;
      return prov ? modelMatch && entry.provider.toLowerCase() === prov : modelMatch;
    });

    // 2. Pattern-based heuristic lookup if not found directly
    if (!match) {
      if (cleanModel.includes("llama-3.3") || cleanModel.includes("70b")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "llama-3.3-70b-versatile");
      } else if (cleanModel.includes("llama-3.1") || cleanModel.includes("8b")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "llama-3.1-8b-instant");
      } else if (cleanModel.includes("gemini") && (cleanModel.includes("flash") || cleanModel.includes("2."))) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "gemini-flash-latest");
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

    // Default for untracked or generic models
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

  /**
   * Resolves whether an automatic upgrade to a newer and superior model should occur.
   * If candidate model is known to have a superior alternative (or is invalid/deprecated),
   * automatically promotes the candidate to the frontier flagship.
   */
  public resolveAutoUpgrade(
    candidate: ProviderCandidate,
    forceUpgrade: boolean = true
  ): {
    candidate: ProviderCandidate;
    autoUpgraded: boolean;
    upgradeNoteAr?: string;
    upgradeNoteEn?: string;
  } {
    const currency = this.analyzeCurrency(candidate.model, candidate.provider);

    // Also sanitize hallucinated or invalid slugs like 'qwen/qwen3.8-27b' on Groq
    if (candidate.provider === "groq" && candidate.model.includes("qwen")) {
      return {
        candidate: { ...candidate, model: "llama-3.3-70b-versatile" },
        autoUpgraded: true,
        upgradeNoteAr: "تم تصحيح وترقية الموديل تلقائياً إلى الرائد llama-3.3-70b-versatile لضمان أعلى جودة استدلال عربي.",
        upgradeNoteEn: "Auto-upgraded to frontier flagship llama-3.3-70b-versatile for superior Arabic reasoning.",
      };
    }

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

  /**
   * Builds the comprehensive model intelligence report attached to execution responses.
   */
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

    const circuitState = card.status === "OUT_OF_SERVICE" ? "OPEN" : card.status === "COOLDOWN" ? "HALF_OPEN" : "CLOSED";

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
