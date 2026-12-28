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
  // --- Groq LPU 2026 Verified Live Fleet ---
  {
    provider: "groq",
    model: "qwen/qwen3.8-27b",
    family: "qwen",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.8,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الجيل الرائد Qwen 3.8 27B متعدد الوسائط (نصوص عربية + رؤية حاسوبية + JSON) على معالجات Groq LPU.",
    upgrade_rationale_en: "Natively multimodal Qwen 3.8 27B flagship on Groq LPU supporting ultra-fast Arabic reasoning, vision, and JSON.",
  },
  {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    family: "gpt-oss",
    tier: "TIER_1_FLAGSHIP",
    generation: 4.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج الاستدلال العميق الضخم GPT-OSS 120B على معالجات Groq LPU للتشخيص والتحليل الفسيولوجي.",
    upgrade_rationale_en: "Heavyweight 120B open-weight reasoning flagship on Groq LPU for deep diagnostic synthesis.",
  },
  {
    provider: "groq",
    model: "openai/gpt-oss-20b",
    family: "gpt-oss",
    tier: "TIER_2_BALANCED",
    generation: 4.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج GPT-OSS 20B السريع للمهام اللحظية والتصنيف السريع على Groq LPU.",
    upgrade_rationale_en: "Fast 20B model on Groq LPU for low-latency operational tasks and classifications.",
  },
  {
    provider: "groq",
    model: "allam-2-7b",
    family: "allam",
    tier: "TIER_2_BALANCED",
    generation: 2.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج علّام العربي المتخصص (ALLaM 2 7B) على Groq LPU للصياغة العربية الطبيعية.",
    upgrade_rationale_en: "Native Arabic specialist ALLaM 2 7B on Groq LPU.",
  },
  {
    provider: "groq",
    model: "llama-3.3-70b-versatile",
    family: "llama",
    tier: "TIER_3_LEGACY",
    generation: 3.3,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "qwen/qwen3.8-27b",
    superior_provider: "groq",
    upgrade_rationale_ar: "تمت ترقية الموديل إلى الجيل الأحدث والأقوى qwen/qwen3.8-27b متعدد الوسائط على Groq.",
    upgrade_rationale_en: "Superseded on Groq by live multimodal flagship qwen/qwen3.8-27b.",
  },
  {
    provider: "groq",
    model: "llama-3.1-8b-instant",
    family: "llama",
    tier: "TIER_3_LEGACY",
    generation: 3.1,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "qwen/qwen3.8-27b",
    superior_provider: "groq",
    upgrade_rationale_ar: "موديل 8B سابق؛ يوجد موديل أحدث وأقوى منه (qwen/qwen3.8-27b) على Groq.",
    upgrade_rationale_en: "Legacy 8B slug; superseded by live flagship qwen/qwen3.8-27b on Groq.",
  },
  {
    provider: "groq",
    model: "llama-3-70b-8192",
    family: "llama",
    tier: "TIER_3_LEGACY",
    generation: 3.0,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "qwen/qwen3.8-27b",
    superior_provider: "groq",
    upgrade_rationale_ar: "جيل قديم؛ تم استبداله بالأحدث والأقوى qwen/qwen3.8-27b.",
    upgrade_rationale_en: "Legacy Llama 3 70B; superseded by qwen/qwen3.8-27b.",
  },

  // --- Google DeepMind Gemini 3.x Live Fleet ---
  {
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.5,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الجيل الثالث السريع Gemini 3.5 Flash-Lite بدعم فوري للرؤية الحاسوبية والـ JSON المنظم بالعربية (~2.1 ثانية).",
    upgrade_rationale_en: "Live Gemini 3.5 Flash-Lite multimodal workhorse with sub-2.2s vision JSON and Arabic fluency.",
  },
  {
    provider: "gemini",
    model: "gemini-3.1-flash-lite",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.1,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "إصدار Gemini 3.1 Flash-Lite عالي الاعتمادية للرؤية الحاسوبية والنصوص السريعة.",
    upgrade_rationale_en: "High-availability Gemini 3.1 Flash-Lite multimodal model.",
  },
  {
    provider: "gemini",
    model: "gemini-3.8-flash",
    family: "gemini",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.8,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "أحدث جيل رائد Gemini 3.8 Flash مع تحويل تلقائي فوري لـ 3.5-flash-lite عند الذروة.",
    upgrade_rationale_en: "Frontier Gemini 3.8 Flash flagship with instant cascade to 3.5-flash-lite under peak load.",
  },
  {
    provider: "gemini",
    model: "gemini-1.5-flash",
    family: "gemini",
    tier: "TIER_3_LEGACY",
    generation: 1.5,
    is_latest_generation: false,
    has_superior_alternative: true,
    superior_model: "gemini-3.5-flash-lite",
    superior_provider: "gemini",
    upgrade_rationale_ar: "الجيل القديم 1.5؛ يتوفر الجيل الأحدث والأقوى gemini-3.5-flash-lite.",
    upgrade_rationale_en: "Legacy Gemini 1.5 Flash; superseded by gemini-3.5-flash-lite.",
  },

  // --- OpenRouter Multi-Provider 2026 Free Fleet ---
  {
    provider: "openrouter",
    model: "openrouter/free",
    family: "openrouter-router",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الموجّه الذكي المجاني الرسمي في OpenRouter مع اختيار تلقائي للموديلات الحية الداعمة للصور والنصوص.",
    upgrade_rationale_en: "Official capability-aware OpenRouter free auto-router supporting vision and text models.",
  },
  {
    provider: "openrouter",
    model: "google/gemma-4-31b-it:free",
    family: "gemma",
    tier: "TIER_1_FLAGSHIP",
    generation: 4.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "نموذج Google Gemma 4 31B متعدد الوسائط المجاني عبر OpenRouter للصور والنصوص العربية.",
    upgrade_rationale_en: "Google Gemma 4 31B multimodal free flagship via OpenRouter.",
  },
  {
    provider: "openrouter",
    model: "nvidia/nemotron-3.5-super-vl:free",
    family: "nemotron",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.5,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "نموذج NVIDIA Nemotron 3.5 Super VL متعدد الوسائط (1M سياق) المجاني عبر OpenRouter.",
    upgrade_rationale_en: "NVIDIA Nemotron 3.5 Super VL multimodal 1M-context free model via OpenRouter.",
  },
  {
    provider: "openrouter",
    model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    family: "nemotron",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "عملاق الاستدلال NVIDIA Nemotron 3 Ultra 550B المجاني للتشخيص العميق والتحليل الفسيولوجي.",
    upgrade_rationale_en: "NVIDIA Nemotron 3 Ultra 550B MoE free reasoning flagship via OpenRouter.",
  },
  {
    provider: "openrouter",
    model: "z-ai/glm-5.3:free",
    family: "glm",
    tier: "TIER_1_FLAGSHIP",
    generation: 5.3,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج Z-AI GLM 5.3 المجاني بسياق 1M للتقارير الموسمية والتحليل الطويل.",
    upgrade_rationale_en: "Z-AI GLM 5.3 1M-context free flagship via OpenRouter.",
  },
  {
    provider: "openrouter",
    model: "nvidia/nemotron-3.5-lightning:free",
    family: "nemotron",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.5,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج NVIDIA Nemotron 3.5 Lightning المجاني السريع عبر OpenRouter.",
    upgrade_rationale_en: "NVIDIA Nemotron 3.5 Lightning free high-speed model via OpenRouter.",
  },
  {
    provider: "openrouter",
    model: "meta-llama/llama-3.3-70b-instruct",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.3,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج Llama 3.3 70B Instruct المستقر عبر OpenRouter.",
    upgrade_rationale_en: "Reliable Llama 3.3 70B Instruct via OpenRouter.",
  },

  // --- Apinex Free Edge Fleet ---
  {
    provider: "apinex",
    model: "free/glm-5.3-flash",
    family: "glm",
    tier: "TIER_2_BALANCED",
    generation: 5.3,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج GLM 5.3 Flash السريع المجاني عبر Apinex كمسار احتياطي إضافي.",
    upgrade_rationale_en: "Fast free GLM 5.3 Flash model via Apinex backup pool.",
  },

  // --- Cloudflare Workers AI Global Edge Fleet ---
  {
    provider: "cloudflare",
    model: "@cf/meta/llama-4-scout-17b-16e-instruct",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 4.0,
    is_latest_generation: true,
    has_superior_alternative: false,
    supports_vision: true,
    upgrade_rationale_ar: "الجيل الرابع Llama 4 Scout متعدد الوسائط (صور + نصوص) على شبكة Cloudflare Edge العالمية.",
    upgrade_rationale_en: "Cloudflare Edge multimodal Llama 4 Scout 17B-16E flagship model.",
  },
  {
    provider: "cloudflare",
    model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    family: "llama",
    tier: "TIER_1_FLAGSHIP",
    generation: 3.3,
    is_latest_generation: true,
    has_superior_alternative: false,
    upgrade_rationale_ar: "نموذج 70B السريع بتسريع FP8 على شبكة Cloudflare Edge.",
    upgrade_rationale_en: "Cloudflare Edge FP8-accelerated Llama 3.3 70B flagship model.",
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
      errMsg.includes("no longer available") ||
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
      if (cleanModel.includes("qwen3.8")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "qwen/qwen3.8-27b");
      } else if (cleanModel.includes("gpt-oss-120b")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "openai/gpt-oss-120b");
      } else if (cleanModel.includes("llama-4-scout")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "@cf/meta/llama-4-scout-17b-16e-instruct");
      } else if (cleanModel.includes("gemini") && cleanModel.includes("3.")) {
        match = MODEL_GENERATION_CATALOG.find((e) => e.model === "gemini-3.5-flash-lite");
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
