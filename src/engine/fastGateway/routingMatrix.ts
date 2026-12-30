import { ChatCompletionRequest, ProviderCandidate } from "./types.js";
import { CognitiveIntentAnalyzer } from "./intentAnalyzer.js";
import { liveModelDiscoveryService } from "./liveModelDiscoveryService.js";

export type RoutingProfile =
  | "vision_meal"
  | "arabic_coaching"
  | "deep_diagnosis"
  | "fast_gym_floor"
  | "micro_classification"
  | "long_context";

/**
 * Infers provider & preserves explicit model slug for caller-supplied models[] or dynamic router picks.
 */
export function inferCandidateFromSlug(rawSlug: string): ProviderCandidate | null {
  const clean = rawSlug.trim();
  if (!clean || clean === "auto") return null;
  const lower = clean.toLowerCase();

  if (lower.startsWith("@cf/")) {
    return { provider: "cloudflare", model: clean, apiKey: "", preserveModel: true };
  }
  if (lower.startsWith("gemini")) {
    return { provider: "gemini", model: clean, apiKey: "", preserveModel: true };
  }
  if (lower.startsWith("free/")) {
    return { provider: "apinex", model: clean, apiKey: "", preserveModel: true };
  }
  if (
    lower.startsWith("qwen/") ||
    lower.startsWith("openai/gpt-oss") ||
    lower === "allam-2-7b" ||
    lower.includes("llama-3.3-70b-versatile") ||
    lower.includes("llama-3.1-8b-instant")
  ) {
    return { provider: "groq", model: clean, apiKey: "", preserveModel: lower === "allam-2-7b" || lower.includes("gpt-oss") || lower.includes("qwen3.8") };
  }
  if (lower === "openrouter/free" || lower.includes(":free") || lower.startsWith("google/gemma") || lower.startsWith("nvidia/") || lower.startsWith("z-ai/") || lower.startsWith("meta-llama/")) {
    return { provider: "openrouter", model: clean, apiKey: "", preserveModel: true };
  }
  return null;
}

export function shouldSkipVectorMemory(req: ChatCompletionRequest): boolean {
  if (req.skip_memory === true) return true;
  if (CognitiveIntentAnalyzer.hasMultimodalImages(req)) return true;

  const hint = (req.model || "").toLowerCase().trim();
  if (
    hint === "vision_meal" ||
    hint === "micro_classification" ||
    hint === "fast_gym_floor" ||
    hint === "long_context" ||
    hint === "openai/gpt-oss-20b" ||
    hint === "badge" ||
    hint === "sentiment"
  ) {
    return true;
  }
  return false;
}

function deduplicateCandidates(list: ProviderCandidate[]): ProviderCandidate[] {
  const seen = new Set<string>();
  const out: ProviderCandidate[] = [];
  for (const c of list) {
    const key = `${c.provider.toLowerCase()}:${c.model.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

function buildVisionChain(): ProviderCandidate[] {
  const discoveredOr = liveModelDiscoveryService.getCachedFreeOpenRouterVisionModels();
  const discoveredGroq = liveModelDiscoveryService.getCachedGroqVisionModels();
  return [
    { provider: "gemini", model: "gemini-helium", apiKey: "", preserveModel: true },
    { provider: "groq", model: discoveredGroq[0] || "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
    { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "", preserveModel: true },
    { provider: "gemini", model: "gemini-3.1-flash-lite", apiKey: "", preserveModel: true },
    { provider: "cloudflare", model: "@cf/meta/llama-4-scout-17b-16e-instruct", apiKey: "", preserveModel: true },
    { provider: "openrouter", model: "google/gemma-4-31b-it:free", apiKey: "", preserveModel: true },
    { provider: "openrouter", model: "nvidia/nemotron-3.5-super-vl:free", apiKey: "", preserveModel: true },
    ...discoveredOr.map((m) => ({ provider: "openrouter", model: m, apiKey: "", preserveModel: true })),
    { provider: "openrouter", model: "openrouter/free", apiKey: "", preserveModel: true },
  ];
}

function buildProfileChain(profile: RoutingProfile): ProviderCandidate[] {
  switch (profile) {
    case "vision_meal":
      return buildVisionChain();
    case "arabic_coaching":
      return [
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
        { provider: "groq", model: "allam-2-7b", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "", preserveModel: true },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "google/gemma-4-31b-it:free", apiKey: "", preserveModel: true },
        { provider: "apinex", model: "free/glm-5.3-flash", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "openrouter/free", apiKey: "", preserveModel: true },
      ];
    case "deep_diagnosis":
      return [
        { provider: "groq", model: "openai/gpt-oss-120b", apiKey: "", preserveModel: true },
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "z-ai/glm-5.3:free", apiKey: "", preserveModel: true },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "", preserveModel: true },
      ];
    case "fast_gym_floor":
      return [
        { provider: "groq", model: "openai/gpt-oss-20b", apiKey: "", preserveModel: true },
        { provider: "groq", model: "allam-2-7b", apiKey: "", preserveModel: true },
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.1-flash-lite", apiKey: "", preserveModel: true },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "", preserveModel: true },
        { provider: "apinex", model: "free/glm-5.3-flash", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "openrouter/free", apiKey: "", preserveModel: true },
      ];
    case "micro_classification":
      return [
        { provider: "groq", model: "openai/gpt-oss-20b", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.1-flash-lite", apiKey: "", preserveModel: true },
        { provider: "apinex", model: "free/glm-5.3-flash", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "nvidia/nemotron-3.5-lightning:free", apiKey: "", preserveModel: true },
      ];
    case "long_context":
      return [
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.1-flash-lite", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "z-ai/glm-5.3:free", apiKey: "", preserveModel: true },
        { provider: "openrouter", model: "nvidia/nemotron-3.5-lightning:free", apiKey: "", preserveModel: true },
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
      ];
  }
}

/**
 * Resolves the prioritized, deduplicated multi-provider failover chain for any request.
 * Honors explicit caller `req.models[]` and dynamic vision model picks (e.g. 90/10 accuracy router).
 */
export function resolveRoutingChain(modelHint?: string, req?: ChatCompletionRequest): ProviderCandidate[] {
  const hint = (modelHint || "auto").toLowerCase().trim();
  const hasImages = req ? CognitiveIntentAnalyzer.hasMultimodalImages(req) : false;

  const preferredPrefix: ProviderCandidate[] = [];
  if (req?.models && req.models.length > 0) {
    for (const m of req.models) {
      const inferred = inferCandidateFromSlug(m);
      if (inferred) preferredPrefix.push(inferred);
    }
  }

  let baseChain: ProviderCandidate[];

  // 0. Multimodal Vision (honors explicit vision model pick before default vision_meal cascade!)
  if (hasImages || hint.includes("vision") || hint.includes("meal_photo")) {
    const explicitVision =
      req?.model && req.model !== "auto" && !req.model.toLowerCase().includes("vision")
        ? inferCandidateFromSlug(req.model)
        : null;
    baseChain = explicitVision ? [explicitVision, ...buildVisionChain()] : buildVisionChain();
  } else if (
    hint === "micro_classification" ||
    hint.includes("micro") ||
    hint.includes("llama-3.1") ||
    hint.includes("8b") ||
    hint.includes("badge") ||
    hint.includes("sentiment") ||
    hint === "openai/gpt-oss-20b"
  ) {
    baseChain = buildProfileChain("micro_classification");
  } else if (
    hint === "fast_gym_floor" ||
    hint.includes("swap") ||
    hint.includes("draft") ||
    hint.includes("fast_floor")
  ) {
    baseChain = buildProfileChain("fast_gym_floor");
  } else if (
    hint === "deep_diagnosis" ||
    hint.includes("deepseek") ||
    hint.includes("reasoning") ||
    hint.includes("diagnosis") ||
    hint.includes("plateau") ||
    hint === "openai/gpt-oss-120b"
  ) {
    baseChain = buildProfileChain("deep_diagnosis");
  } else if (
    hint === "long_context" ||
    hint.includes("gemini") ||
    hint.includes("wrapped") ||
    hint.includes("context") ||
    hint.includes("massive") ||
    hint.includes("intake")
  ) {
    baseChain = buildProfileChain("long_context");
  } else if (
    hint === "arabic_coaching" ||
    hint.includes("arabic") ||
    hint.includes("coaching") ||
    hint.includes("trainee") ||
    hint.includes("qwen") ||
    hint.includes("roleplay") ||
    hint.includes("chat") ||
    hint.includes("customer") ||
    hint.includes("llama-3.3") ||
    hint.includes("70b")
  ) {
    baseChain = buildProfileChain("arabic_coaching");
  } else if (req) {
    const intent = CognitiveIntentAnalyzer.analyze(req);
    switch (intent.domain) {
      case "VISION_MULTIMODAL":
        baseChain = buildVisionChain();
        break;
      case "DEEP_REASONING":
        baseChain = buildProfileChain("deep_diagnosis");
        break;
      case "MASSIVE_CONTEXT":
        baseChain = buildProfileChain("long_context");
        break;
      case "ARABIC_SPECIALIST":
      case "VISUAL_CANVAS":
      case "CODE_SYSTEMS":
      case "FAST_CHAT":
      default:
        baseChain = buildProfileChain("arabic_coaching");
        break;
    }
  } else {
    baseChain = buildProfileChain("arabic_coaching");
  }

  return deduplicateCandidates([...preferredPrefix, ...baseChain]);
}
