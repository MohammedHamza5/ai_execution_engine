import { ChatCompletionRequest, ChatCompletionResponse, ProviderCandidate } from "./types.js";
import { keyPoolManager } from "./keyPoolManager.js";
import { CognitiveIntentAnalyzer } from "./intentAnalyzer.js";
import { swarmSmoother } from "./swarmConcurrencySmoother.js";
import { ProviderAdapterRegistry } from "../../adapters/adapterRegistry.js";
import { generateUUIDv7 } from "../../domain/common/id.js";
import { modelIntelligenceService, ModelLivenessCard } from "./modelIntelligenceService.js";
import { liveModelDiscoveryService } from "./liveModelDiscoveryService.js";
import { extractImagesFromContent, extractTextFromContent } from "../../adapters/multimodalUtils.js";
import { NormalizedImagePart } from "../../adapters/types.js";

const registry = new ProviderAdapterRegistry(true);

export class FastInferenceDispatcher {
  public static extractImages(req: ChatCompletionRequest): NormalizedImagePart[] {
    const images: NormalizedImagePart[] = [];
    for (const msg of req.messages || []) {
      if (Array.isArray(msg.content)) {
        images.push(...extractImagesFromContent(msg.content));
      }
    }
    return images;
  }

  private static sanitizeOutputText(raw: unknown, isJson: boolean): string {
    let cleanText = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    if (isJson || /<think>[\s\S]*?<\/think>/i.test(cleanText)) {
      cleanText = cleanText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    }
    if (isJson) {
      const jsonMatch = cleanText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
      if (jsonMatch) {
        cleanText = jsonMatch[1].trim();
      }
    }
    return cleanText;
  }

  public static async dispatch(req: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    liveModelDiscoveryService.triggerBackgroundRefreshIfStale();

    const modelHint = req.model || req.models?.[0] || "auto";
    const isJson = req.response_format?.type === "json_object";
    const prompt = this.formatPrompt(req);
    const images = this.extractImages(req);
    const hasImages = images.length > 0;
    const chain = this.buildCandidateChain(modelHint, req);
    let lastError: Error | null = null;

    // Vision structured JSON defaults to thinkingBudget=0 for fast <2s extraction unless specified
    const defaultThinkingBudget =
      req.thinking_budget !== undefined ? req.thinking_budget : hasImages && isJson ? 0 : undefined;

    for (const rawCandidate of chain) {
      const upgradeRes = modelIntelligenceService.resolveAutoUpgrade(rawCandidate, !hasImages);
      const candidate = upgradeRes.candidate;

      const isHealthy = modelIntelligenceService.isModelHealthy(candidate.provider, candidate.model);
      if (!isHealthy) {
        console.warn(
          `[FastDispatcher] Skipping candidate ${candidate.provider}/${candidate.model} - marked OUT_OF_SERVICE or in COOLDOWN.`
        );
        continue;
      }

      const adapter = registry.getAdapter(candidate.provider);
      if (!adapter) continue;

      const startTime = Date.now();
      try {
        const result = await swarmSmoother.schedule(candidate.provider, async (keyInfo) => {
          const reqId = generateUUIDv7();
          try {
            return await adapter.execute(
              {
                requestId: reqId,
                taskId: reqId,
                stepId: reqId,
                attemptId: reqId,
                resourceId: reqId,
                modelId: candidate.model,
                prompt,
                systemInstruction: this.mergeSystemInstructions(req),
                images: hasImages ? images : undefined,
                timeoutMs: hasImages ? 22_000 : 25_000,
                parameters: {
                  temperature: req.temperature ?? (isJson ? 0.2 : 0.6),
                  maxOutputTokens: req.max_tokens ?? 2048,
                  responseFormat: isJson ? "json" : "text",
                  thinkingBudget: defaultThinkingBudget,
                  ...(candidate.provider === "cloudflare" && keyInfo.accountId
                    ? { accountId: keyInfo.accountId }
                    : {}),
                },
              },
              keyInfo.apiKey
            );
          } catch (execErr: any) {
            const msg = String(execErr?.message || "").toLowerCase();
            if (msg.includes("rate") || msg.includes("429") || msg.includes("quota")) {
              keyPoolManager.markCooldown(candidate.provider, keyInfo.apiKey, 60_000);
            }
            throw execErr;
          }
        });

        const latencyMs = Date.now() - startTime;
        modelIntelligenceService.recordSuccess(candidate.provider, candidate.model, latencyMs);

        const cleanText = this.sanitizeOutputText(result.outputText, isJson);
        const actualCostUsd = this.estimateCostUsd(
          candidate.provider,
          candidate.model,
          result.usage.inputTokens,
          result.usage.outputTokens
        );

        const intelligence = modelIntelligenceService.buildIntelligenceReport({
          modelRequested: modelHint,
          candidate,
          latencyMs,
          autoUpgraded: upgradeRes.autoUpgraded,
          upgradeNoteAr: upgradeRes.upgradeNoteAr,
          upgradeNoteEn: upgradeRes.upgradeNoteEn,
        });

        return {
          id: `chatcmpl-${generateUUIDv7()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: `${candidate.provider}/${candidate.model}`,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: cleanText },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: result.usage.inputTokens,
            completion_tokens: result.usage.outputTokens,
            total_tokens: result.usage.totalTokens,
          },
          billing: {
            provider: candidate.provider,
            model_used: candidate.model,
            prompt_tokens: result.usage.inputTokens,
            completion_tokens: result.usage.outputTokens,
            total_tokens: result.usage.totalTokens,
            actual_cost_usd: actualCostUsd,
          },
          _intelligence: intelligence,
        };
      } catch (err: any) {
        const latencyMs = Date.now() - startTime;
        modelIntelligenceService.recordFailure(candidate.provider, candidate.model, err, latencyMs);
        console.warn(
          `[FastDispatcher] Candidate ${candidate.provider}/${candidate.model} failed:`,
          err?.message || err
        );
        lastError = err;
      }
    }

    throw new Error(
      `All provider tiers failed in FastInferenceDispatcher. Last error: ${lastError?.message || "No keys available"}`
    );
  }

  public static async dispatchStream(
    req: ChatCompletionRequest,
    onChunk: (deltaText: string, modelLabel: string) => void
  ): Promise<ChatCompletionResponse> {
    liveModelDiscoveryService.triggerBackgroundRefreshIfStale();

    const modelHint = req.model || req.models?.[0] || "auto";
    const isJson = req.response_format?.type === "json_object";
    const prompt = this.formatPrompt(req);
    const images = this.extractImages(req);
    const hasImages = images.length > 0;
    const chain = this.buildCandidateChain(modelHint, req);
    let lastError: Error | null = null;

    for (const rawCandidate of chain) {
      const upgradeRes = modelIntelligenceService.resolveAutoUpgrade(rawCandidate, !hasImages);
      const candidate = upgradeRes.candidate;
      if (!modelIntelligenceService.isModelHealthy(candidate.provider, candidate.model)) {
        continue;
      }

      const adapter = registry.getAdapter(candidate.provider);
      if (!adapter) continue;

      const modelLabel = `${candidate.provider}/${candidate.model}`;
      const startTime = Date.now();
      let emittedAnyChunk = false;

      try {
        const result = await swarmSmoother.schedule(candidate.provider, async (keyInfo) => {
          const reqId = generateUUIDv7();
          const unifiedReq = {
            requestId: reqId,
            taskId: reqId,
            stepId: reqId,
            attemptId: reqId,
            resourceId: reqId,
            modelId: candidate.model,
            prompt,
            systemInstruction: this.mergeSystemInstructions(req),
            images: hasImages ? images : undefined,
            timeoutMs: 30_000,
            parameters: {
              temperature: req.temperature ?? 0.6,
              maxOutputTokens: req.max_tokens ?? 2048,
              responseFormat: (isJson ? "json" : "text") as "json" | "text",
              thinkingBudget: req.thinking_budget,
              ...(candidate.provider === "cloudflare" && keyInfo.accountId
                ? { accountId: keyInfo.accountId }
                : {}),
            },
          };

          try {
            if (adapter.executeStream) {
              return await adapter.executeStream(unifiedReq, keyInfo.apiKey, (delta) => {
                if (delta) {
                  emittedAnyChunk = true;
                  onChunk(delta, modelLabel);
                }
              });
            }
            const syncRes = await adapter.execute(unifiedReq, keyInfo.apiKey);
            for (const part of syncRes.outputText.split(/(\s+)/)) {
              if (part) {
                emittedAnyChunk = true;
                onChunk(part, modelLabel);
              }
            }
            return syncRes;
          } catch (execErr: any) {
            const msg = String(execErr?.message || "").toLowerCase();
            if (msg.includes("rate") || msg.includes("429") || msg.includes("quota")) {
              keyPoolManager.markCooldown(candidate.provider, keyInfo.apiKey, 60_000);
            }
            throw execErr;
          }
        });

        const latencyMs = Date.now() - startTime;
        modelIntelligenceService.recordSuccess(candidate.provider, candidate.model, latencyMs);

        return {
          id: `chatcmpl-${generateUUIDv7()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: modelLabel,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: result.outputText },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: result.usage.inputTokens,
            completion_tokens: result.usage.outputTokens,
            total_tokens: result.usage.totalTokens,
          },
        };
      } catch (err: any) {
        const latencyMs = Date.now() - startTime;
        modelIntelligenceService.recordFailure(candidate.provider, candidate.model, err, latencyMs);
        lastError = err;
        // If partial bytes were already streamed to client, we cannot cleanly switch mid-sentence
        if (emittedAnyChunk) {
          break;
        }
      }
    }

    throw new Error(
      `Streaming failed across provider tiers. Last error: ${lastError?.message || "No keys available"}`
    );
  }

  public static async probeModel(provider: string, model: string): Promise<ModelLivenessCard> {
    const key = keyPoolManager.getNextKey(provider);
    if (!key) {
      modelIntelligenceService.recordFailure(provider, model, new Error("No API keys configured"));
      return modelIntelligenceService.getLivenessCard(provider, model);
    }
    const adapter = registry.getAdapter(provider);
    if (!adapter) {
      modelIntelligenceService.recordFailure(provider, model, new Error(`No adapter found for provider ${provider}`));
      return modelIntelligenceService.getLivenessCard(provider, model);
    }

    const start = Date.now();
    try {
      const reqId = generateUUIDv7();
      await adapter.execute(
        {
          requestId: reqId,
          taskId: reqId,
          stepId: reqId,
          attemptId: reqId,
          resourceId: reqId,
          modelId: model,
          prompt: "Reply OK",
          timeoutMs: 8000,
          parameters: { maxOutputTokens: 64, temperature: 0.1 },
        },
        key.apiKey
      );
      const latency = Date.now() - start;
      modelIntelligenceService.recordSuccess(provider, model, latency);
    } catch (err: any) {
      const latency = Date.now() - start;
      modelIntelligenceService.recordFailure(provider, model, err, latency);
    }

    return modelIntelligenceService.getLivenessCard(provider, model);
  }

  public static estimateCostUsd(provider: string, model: string, inTokens: number, outTokens: number): number {
    const prov = provider.toLowerCase();
    const mdl = model.toLowerCase();

    if (prov === "groq") {
      if (mdl.includes("70b") || mdl.includes("llama-3.3-70b")) {
        return (inTokens * 0.59 + outTokens * 0.79) / 1_000_000;
      }
      if (mdl.includes("llama-4-scout")) {
        return (inTokens * 0.11 + outTokens * 0.34) / 1_000_000;
      }
      return (inTokens * 0.05 + outTokens * 0.08) / 1_000_000;
    }

    if (prov === "gemini") {
      if (mdl.includes("pro")) {
        return (inTokens * 1.25 + outTokens * 5.0) / 1_000_000;
      }
      return (inTokens * 0.075 + outTokens * 0.3) / 1_000_000;
    }

    if (prov === "cloudflare" || prov === "apinex" || mdl.includes("free")) {
      return 0.0;
    }

    return (inTokens * 0.15 + outTokens * 0.6) / 1_000_000;
  }

  public static mergeSystemInstructions(req: ChatCompletionRequest): string | undefined {
    const merged = (req.messages || [])
      .filter((m) => m.role === "system")
      .map((m) => extractTextFromContent(m.content).trim())
      .filter(Boolean)
      .join("\n\n");
    return merged.length > 0 ? merged : undefined;
  }

  public static formatPrompt(req: ChatCompletionRequest): string {
    const messages = req.messages || [];
    const nonSystem = messages.filter((m) => m.role !== "system");
    const effective = nonSystem.length > 0 ? nonSystem : messages;
    let text = "";
    if (effective.length === 1 && effective[0].role === "user") {
      text = extractTextFromContent(effective[0].content);
    } else {
      text = effective
        .map((m) => `${m.role.toUpperCase()}: ${extractTextFromContent(m.content)}`)
        .join("\n\n");
    }
    if (req.response_format?.type === "json_object" && !/json/i.test(text)) {
      text += "\n\n(Respond with a valid JSON object)";
    }
    return text;
  }

  public static buildCandidateChain(modelHint?: string, req?: ChatCompletionRequest): ProviderCandidate[] {
    const hint = (modelHint || "auto").toLowerCase();
    const hasImages = req ? CognitiveIntentAnalyzer.hasMultimodalImages(req) : false;

    // 0. Dedicated Multimodal Vision Chain (Verified Dec 2026 Live Vision Fleet: ~2.1s across 16 keys)
    if (hasImages || hint.includes("vision") || hint.includes("meal_photo")) {
      const orVisionModels = liveModelDiscoveryService.getCachedFreeOpenRouterVisionModels();
      const groqVisionModels = liveModelDiscoveryService.getCachedGroqVisionModels();
      return [
        { provider: "groq", model: groqVisionModels[0] || "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.1-flash-lite", apiKey: "", preserveModel: true },
        { provider: "cloudflare", model: "@cf/meta/llama-4-scout-17b-16e-instruct", apiKey: "", preserveModel: true },
        ...orVisionModels.map((m) => ({ provider: "openrouter" as const, model: m, apiKey: "", preserveModel: true })),
      ];
    }

    // 1. Arabic Coaching, Trainee Companion & Plan Synthesis
    if (
      hint.includes("arabic") ||
      hint.includes("coaching") ||
      hint.includes("trainee") ||
      hint.includes("qwen") ||
      hint.includes("roleplay") ||
      hint.includes("chat") ||
      hint.includes("customer")
    ) {
      return [
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "" },
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "" },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "" },
        { provider: "openrouter", model: "openrouter/free", apiKey: "" },
      ];
    }

    // 2. Deep Diagnostic Reasoning, Plateau Analysis & Evidence Synthesis
    if (hint.includes("deepseek") || hint.includes("reasoning") || hint.includes("diagnosis") || hint.includes("plateau")) {
      return [
        { provider: "groq", model: "openai/gpt-oss-120b", apiKey: "" },
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "" },
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "" },
        { provider: "openrouter", model: "openrouter/free", apiKey: "" },
      ];
    }

    // 3. Massive Context, Seasonal Retrospectives & Coach DNA File Ingestion
    if (hint.includes("gemini") || hint.includes("wrapped") || hint.includes("context") || hint.includes("massive") || hint.includes("intake")) {
      return [
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "" },
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "" },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "" },
        { provider: "openrouter", model: "openrouter/free", apiKey: "" },
      ];
    }

    // 4. Instant Operations Swaps & Drafts
    if (hint.includes("llama-3.3") || hint.includes("swap") || hint.includes("draft") || hint.includes("70b")) {
      return [
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "" },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "" },
        { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "" },
        { provider: "openrouter", model: "openrouter/free", apiKey: "" },
      ];
    }

    // 5. Ultra-Fast Micro-Tasks, Sentiment & Badge Tagging
    if (hint.includes("micro") || hint.includes("llama-3.1") || hint.includes("8b") || hint.includes("badge") || hint.includes("sentiment")) {
      return [
        { provider: "groq", model: "openai/gpt-oss-20b", apiKey: "", preserveModel: true },
        { provider: "gemini", model: "gemini-3.1-flash-lite", apiKey: "", preserveModel: true },
        { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "", preserveModel: true },
      ];
    }

    // 6. Cognitive Semantic Intent Dispatching
    if (req) {
      const intent = CognitiveIntentAnalyzer.analyze(req);
      switch (intent.domain) {
        case "VISION_MULTIMODAL":
          return [
            { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "", preserveModel: true },
            { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "", preserveModel: true },
            { provider: "cloudflare", model: "@cf/meta/llama-4-scout-17b-16e-instruct", apiKey: "", preserveModel: true },
            { provider: "openrouter", model: "openrouter/free", apiKey: "", preserveModel: true },
          ];
        case "DEEP_REASONING":
          return [
            { provider: "groq", model: "openai/gpt-oss-120b", apiKey: "" },
            { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "" },
            { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "" },
          ];
        case "ARABIC_SPECIALIST":
        case "MASSIVE_CONTEXT":
        case "VISUAL_CANVAS":
        case "CODE_SYSTEMS":
        case "FAST_CHAT":
        default:
          return [
            { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "" },
            { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "" },
            { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "" },
            { provider: "openrouter", model: "openrouter/free", apiKey: "" },
          ];
      }
    }

    return [
      { provider: "groq", model: "qwen/qwen3.8-27b", apiKey: "" },
      { provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "" },
      { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "" },
      { provider: "openrouter", model: "openrouter/free", apiKey: "" },
    ];
  }
}
