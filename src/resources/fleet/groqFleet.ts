import { FleetResourceConfig } from "../fleetSeedConfig.js";

export function getGroqFleet(): FleetResourceConfig[] {
  const textAndJson = {
    inputs: ["TEXT"] as const,
    outputs: ["TEXT", "STRUCTURED_JSON"] as const,
  };
  const visionAndJson = {
    inputs: ["TEXT", "IMAGE"] as const,
    outputs: ["TEXT", "STRUCTURED_JSON"] as const,
  };

  return [
    {
      providerSlug: "groq",
      providerName: "GroqCloud",
      providerType: "direct",
      modelSlug: "llama-3.3-70b-versatile",
      modelName: "Llama 3.3 70B Versatile (Groq Reasoning)",
      modelFamily: "llama",
      capabilities: ["text", "reasoning", "arabic", "json"],
      credentialName: "Groq Fleet Slot 1 (Arabic & Reasoning)",
      secretRef: "env:GROQ_API_KEY_1",
      priority: 100,
      rpmQuota: 30,
      taxonomy: {
        modalities: textAndJson,
        archetype: "REASONING_DELIBERATIVE",
        tier: "FRONTIER_HEAVYWEIGHT",
        specializedDomains: ["REASONING", "ARABIC_NLP", "SYSTEMS_ARCHITECTURE"],
      },
    },
    {
      providerSlug: "groq",
      providerName: "GroqCloud",
      providerType: "direct",
      modelSlug: "meta-llama/llama-4-scout-17b-16e-instruct",
      modelName: "Llama 4 Scout 17B-16E Multimodal (Groq Vision)",
      modelFamily: "llama",
      capabilities: ["text", "multimodal", "vision", "json", "fast"],
      credentialName: "Groq Fleet Slot 2 (Multimodal Vision)",
      secretRef: "env:GROQ_API_KEY_2",
      priority: 95,
      rpmQuota: 30,
      taxonomy: {
        modalities: visionAndJson,
        archetype: "DEEP_SYNTHESIS",
        tier: "FRONTIER_HEAVYWEIGHT",
        specializedDomains: ["VISION_OCR", "STRUCTURED_DATA"],
      },
    },
    {
      providerSlug: "groq",
      providerName: "GroqCloud",
      providerType: "direct",
      modelSlug: "llama-3.3-70b-versatile",
      modelName: "Llama 3.3 70B Versatile (Groq Critic)",
      modelFamily: "llama",
      capabilities: ["text", "critic", "validation", "arabic"],
      credentialName: "Groq Fleet Slot 3 (Independent Critic)",
      secretRef: "env:GROQ_API_KEY_3",
      priority: 90,
      rpmQuota: 30,
      taxonomy: {
        modalities: textAndJson,
        archetype: "CLASSIFICATION_GUARD",
        tier: "BALANCED_WORKHORSE",
        specializedDomains: ["CRITIC", "ARBITRATION"],
      },
    },
    {
      providerSlug: "groq",
      providerName: "GroqCloud",
      providerType: "direct",
      modelSlug: "llama-3.1-8b-instant",
      modelName: "Llama 3.1 8B Instant (Groq Micro-Reflex)",
      modelFamily: "llama",
      capabilities: ["text", "fast", "classification", "arabic"],
      credentialName: "Groq Fleet Slot 4 (Micro-Reflex)",
      secretRef: "env:GROQ_API_KEY_4",
      priority: 85,
      rpmQuota: 30,
      taxonomy: {
        modalities: textAndJson,
        archetype: "FAST_REFLEX",
        tier: "EDGE_LIGHT",
        specializedDomains: ["ARABIC_NLP", "LOCALIZATION"],
      },
    },
    {
      providerSlug: "groq",
      providerName: "GroqCloud",
      providerType: "direct",
      modelSlug: "meta-llama/llama-4-scout-17b-16e-instruct",
      modelName: "Llama 4 Scout 17B-16E (Groq Reserve)",
      modelFamily: "llama",
      capabilities: ["text", "multimodal", "vision", "fast"],
      credentialName: "Groq Fleet Slot 5 (Cold Reserve)",
      secretRef: "env:GROQ_API_KEY_5",
      priority: 10,
      rpmQuota: 30,
      taxonomy: {
        modalities: visionAndJson,
        archetype: "FAST_REFLEX",
        tier: "BALANCED_WORKHORSE",
      },
    },
  ];
}
