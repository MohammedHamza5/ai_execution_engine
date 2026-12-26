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
      modelSlug: "qwen/qwen3.8-27b",
      modelName: "Qwen 3.8 27B Multimodal (Groq Arabic & Vision)",
      modelFamily: "qwen",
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
      modelSlug: "qwen/qwen3.8-27b",
      modelName: "Qwen 3.8 27B Multimodal (Groq Vision)",
      modelFamily: "qwen",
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
      modelSlug: "openai/gpt-oss-120b",
      modelName: "GPT-OSS 120B (Groq Deep Reasoning)",
      modelFamily: "gpt-oss",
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
      modelSlug: "openai/gpt-oss-20b",
      modelName: "GPT-OSS 20B (Groq Fast Reflex)",
      modelFamily: "gpt-oss",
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
      modelSlug: "allam-2-7b",
      modelName: "ALLaM 2 7B (Groq Arabic Specialist)",
      modelFamily: "allam",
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
