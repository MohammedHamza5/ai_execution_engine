import { FleetResourceConfig } from "../fleetSeedConfig.js";

export function getOpenRouterFleet(): FleetResourceConfig[] {
  const multimodal = {
    inputs: ["TEXT", "IMAGE"] as const,
    outputs: ["TEXT", "STRUCTURED_JSON"] as const,
  };
  const textOnly = {
    inputs: ["TEXT"] as const,
    outputs: ["TEXT"] as const,
  };

  return [
    {
      providerSlug: "openrouter",
      providerName: "OpenRouter Gateway",
      providerType: "aggregator",
      modelSlug: "openrouter/free",
      modelName: "OpenRouter Capability-Aware Free Router",
      modelFamily: "openrouter",
      capabilities: ["text", "multimodal", "vision", "reasoning", "fallback"],
      credentialName: "OpenRouter Fleet Slot 1 (Auto Free Vision/Text)",
      secretRef: "env:OPENROUTER_API_KEY_1",
      priority: 75,
      rpmQuota: 20,
      taxonomy: {
        modalities: multimodal,
        archetype: "DEEP_SYNTHESIS",
        tier: "BALANCED_WORKHORSE",
        specializedDomains: ["VISION_OCR"],
      },
    },
    {
      providerSlug: "openrouter",
      providerName: "OpenRouter Gateway",
      providerType: "aggregator",
      modelSlug: "google/gemma-4-31b-it:free",
      modelName: "Google Gemma 4 31B Multimodal (Free)",
      modelFamily: "gemma",
      capabilities: ["text", "multimodal", "vision", "reasoning", "fallback"],
      credentialName: "OpenRouter Fleet Slot 2",
      secretRef: "env:OPENROUTER_API_KEY_2",
      priority: 65,
      rpmQuota: 20,
      taxonomy: {
        modalities: multimodal,
        archetype: "DEEP_SYNTHESIS",
        tier: "BALANCED_WORKHORSE",
      },
    },
    {
      providerSlug: "openrouter",
      providerName: "OpenRouter Gateway",
      providerType: "aggregator",
      modelSlug: "nvidia/nemotron-3.5-lightning:free",
      modelName: "NVIDIA Nemotron 3.5 Lightning (Free)",
      modelFamily: "nemotron",
      capabilities: ["text", "reasoning", "diagnostics", "fallback"],
      credentialName: "OpenRouter Fleet Slot 3",
      secretRef: "env:OPENROUTER_API_KEY_3",
      priority: 65,
      rpmQuota: 20,
      taxonomy: {
        modalities: textOnly,
        archetype: "REASONING_DELIBERATIVE",
        tier: "FRONTIER_HEAVYWEIGHT",
      },
    },
    {
      providerSlug: "openrouter",
      providerName: "OpenRouter Gateway",
      providerType: "aggregator",
      modelSlug: "meta-llama/llama-3.3-70b-instruct",
      modelName: "Meta Llama 3.3 70B Instruct",
      modelFamily: "llama",
      capabilities: ["text", "reasoning", "arabic", "fallback"],
      credentialName: "OpenRouter Fleet Slot 4",
      secretRef: "env:OPENROUTER_API_KEY_4",
      priority: 60,
      rpmQuota: 20,
      taxonomy: {
        modalities: textOnly,
        archetype: "REASONING_DELIBERATIVE",
        tier: "BALANCED_WORKHORSE",
        specializedDomains: ["LONG_CONTEXT"],
      },
    },
    {
      providerSlug: "openrouter",
      providerName: "OpenRouter Gateway",
      providerType: "aggregator",
      modelSlug: "openrouter/free",
      modelName: "OpenRouter Free Router (Disaster Recovery)",
      modelFamily: "openrouter",
      capabilities: ["text", "multimodal", "fallback"],
      credentialName: "OpenRouter Fleet Slot 5 (Disaster Recovery)",
      secretRef: "env:OPENROUTER_API_KEY_5",
      priority: 10,
      rpmQuota: 20,
      taxonomy: {
        modalities: multimodal,
        archetype: "FAST_REFLEX",
        tier: "BALANCED_WORKHORSE",
      },
    },
  ];
}
