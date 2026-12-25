import { ChatCompletionRequest, ChatCompletionResponse, ProviderCandidate } from "./types.js";
import { keyPoolManager } from "./keyPoolManager.js";
import { CognitiveIntentAnalyzer } from "./intentAnalyzer.js";
import { swarmSmoother } from "./swarmConcurrencySmoother.js";
import { ProviderAdapterRegistry } from "../../adapters/adapterRegistry.js";
import { generateUUIDv7 } from "../../domain/common/id.js";
import { modelIntelligenceService, ModelLivenessCard } from "./modelIntelligenceService.js";

const registry = new ProviderAdapterRegistry(true);

export class FastInferenceDispatcher {
  public static async dispatch(req: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    const modelHint = req.model || req.models?.[0] || "auto";
    const isJson = req.response_format?.type === "json_object";
    const prompt = this.formatPrompt(req);
    const chain = this.buildCandidateChain(modelHint, req);
    let lastError: Error | null = null;

    for (const rawCandidate of chain) {
      // 1. Auto-Upgrade Check (Check 2: Is there a newer and stronger model available?)
      const upgradeRes = modelIntelligenceService.resolveAutoUpgrade(rawCandidate);
      const candidate = upgradeRes.candidate;

      // 2. Health & Liveness Gate (Check 1: Is the model working and responding or out of service?)
      const isHealthy = modelIntelligenceService.isModelHealthy(candidate.provider, candidate.model);
      if (!isHealthy) {
        console.warn(`[FastDispatcher] Skipping candidate ${candidate.provider}/${candidate.model} - marked OUT_OF_SERVICE or in COOLDOWN.`);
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
                parameters: {
                  temperature: req.temperature ?? 0.7,
                  maxOutputTokens: req.max_tokens ?? 2048,
                  responseFormat: isJson ? "json" : "text",
                  ...(candidate.provider === "cloudflare" && keyInfo.accountId ? { accountId: keyInfo.accountId } : {}),
                } as any,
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
        // Record success in health & liveness watchdog
        modelIntelligenceService.recordSuccess(candidate.provider, candidate.model, latencyMs);

        let cleanText = typeof result.outputText === "string" 
          ? result.outputText 
          : JSON.stringify(result.outputText ?? "");
        if (isJson || /<think>[\s\S]*?<\/think>/.test(cleanText)) {
          cleanText = cleanText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
        }
        if (isJson) {
          const jsonMatch = cleanText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
          if (jsonMatch) {
            cleanText = jsonMatch[1].trim();
          }
        }

        const actualCostUsd = this.estimateCostUsd(
          candidate.provider,
          candidate.model,
          result.usage.inputTokens,
          result.usage.outputTokens
        );

        // Build dual-check intelligence telemetry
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
        // Record failure in health & liveness watchdog
        modelIntelligenceService.recordFailure(candidate.provider, candidate.model, err, latencyMs);
        console.warn(`[FastDispatcher] Candidate ${candidate.provider}/${candidate.model} failed:`, err?.message || err);
        lastError = err;
      }
    }

    throw new Error(`All provider tiers failed in FastInferenceDispatcher. Last error: ${lastError?.message || "No keys available"}`);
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
      await adapter.execute({
        requestId: reqId,
        taskId: reqId,
        stepId: reqId,
        attemptId: reqId,
        resourceId: reqId,
        modelId: model,
        prompt: "ping",
        parameters: { maxOutputTokens: 5, temperature: 0.1 } as any,
      }, key.apiKey);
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

    // Groq rates (approx $0.05/1M in, $0.08/1M out for 8b; $0.59/1M for 70b)
    if (prov === "groq") {
      if (mdl.includes("70b") || mdl.includes("llama-3.3-70b")) {
        return (inTokens * 0.59 + outTokens * 0.79) / 1_000_000;
      }
      return (inTokens * 0.05 + outTokens * 0.08) / 1_000_000;
    }

    // Google Gemini Flash rates ($0.075/1M in, $0.30/1M out; Pro: $1.25/1M in, $5.00/1M out)
    if (prov === "gemini") {
      if (mdl.includes("pro")) {
        return (inTokens * 1.25 + outTokens * 5.00) / 1_000_000;
      }
      return (inTokens * 0.075 + outTokens * 0.30) / 1_000_000;
    }

    // Cloudflare / APInex (free tiers or near-zero)
    if (prov === "cloudflare" || prov === "apinex") {
      return 0.0;
    }

    // Default fallback rate ($0.15/1M in, $0.60/1M out)
    return (inTokens * 0.15 + outTokens * 0.60) / 1_000_000;
  }

  public static mergeSystemInstructions(req: ChatCompletionRequest): string | undefined {
    const merged = (req.messages || [])
      .filter((m) => m.role === "system")
      .map((m) => m.content.trim())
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
      text = effective[0].content;
    } else {
      text = effective.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n\n");
    }
    if (req.response_format?.type === "json_object" && !/json/i.test(text)) {
      text += "\n\n(Respond with a valid JSON object)";
    }
    return text;
  }

  public static buildCandidateChain(modelHint?: string, req?: ChatCompletionRequest): ProviderCandidate[] {
    const hint = (modelHint || "auto").toLowerCase();

    // 1. Arabic Specialist & Roleplay Sales Synthesis (Customer & User Direct Interaction: Top Tier Models)
    if (hint.includes("qwen") || hint.includes("arabic") || hint.includes("roleplay") || hint.includes("chat") || hint.includes("customer")) {
      return [
        { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
        { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
        { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
        { provider: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", apiKey: "" },
      ];
    }

    // 2. Ultra-Fast Diagnostic Reasoning, Plateau Analysis, & Churn Prevention
    if (hint.includes("deepseek") || hint.includes("reasoning") || hint.includes("plateau")) {
      return [
        { provider: "openrouter", model: "deepseek/deepseek-r1:free", apiKey: "" },
        { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
        { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
        { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
      ];
    }

    // 3. Massive Context, Executive Reports & Large Document Synthesis
    if (hint.includes("gemini") || hint.includes("wrapped") || hint.includes("context") || hint.includes("massive") || hint.includes("intake")) {
      return [
        { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
        { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
        { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
      ];
    }

    // 4. Instant Operations Swaps, Drafts & Chat
    if (hint.includes("llama-3.3") || hint.includes("swap") || hint.includes("draft") || hint.includes("70b")) {
      return [
        { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
        { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
        { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
      ];
    }

    // 5. Instant Micro-Badges & Rapid Sentiment Classification
    if (hint.includes("llama-3.1") || hint.includes("8b") || hint.includes("badge") || hint.includes("sentiment")) {
      return [
        { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
        { provider: "groq", model: "llama-3.1-8b-instant", apiKey: "" },
        { provider: "cloudflare", model: "@cf/meta/llama-3.1-8b-instruct", apiKey: "" },
      ];
    }

    // 5b. GLM & Kimi High-Throughput Arabic/General Routing
    if (hint.includes("glm") || hint.includes("kimi")) {
      return [
        { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
        { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
        { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
      ];
    }

    // 6. Generic or Free Prefix Fallbacks
    if (hint.startsWith("free/") || hint.includes("apinex")) {
      return [
        { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
        { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
        { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
      ];
    }

    // 7. Cognitive Semantic Intent Dispatching
    if (req) {
      const intent = CognitiveIntentAnalyzer.analyze(req);
      switch (intent.domain) {
        case "MASSIVE_CONTEXT":
          return [
            { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
            { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
            { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
          ];
        case "VISUAL_CANVAS":
          return [
            { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
            { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
          ];
        case "ARABIC_SPECIALIST":
          return [
            { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
            { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
            { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
          ];
        case "CODE_SYSTEMS":
          return [
            { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
            { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
            { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
          ];
        case "DEEP_REASONING":
          return [
            { provider: "openrouter", model: "deepseek/deepseek-r1:free", apiKey: "" },
            { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
            { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
            { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
          ];
        case "FAST_CHAT":
        default:
          return [
            { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
            { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
            { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
          ];
      }
    }

    // Master Default Fallback Chain
    return [
      { provider: "gemini", model: "gemini-flash-latest", apiKey: "" },
      { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", apiKey: "" },
      { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
      { provider: "cloudflare", model: "@cf/meta/llama-3.1-8b-instruct", apiKey: "" },
    ];
  }
}
