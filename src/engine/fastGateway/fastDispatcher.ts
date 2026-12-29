import {
  AllProvidersExhaustedError,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ProviderCandidate,
} from "./types.js";
import { classifyErrorForKeyPool, keyPoolManager } from "./keyPoolManager.js";
import { swarmSmoother } from "./swarmConcurrencySmoother.js";
import { ProviderAdapterRegistry } from "../../adapters/adapterRegistry.js";
import { generateUUIDv7 } from "../../domain/common/id.js";
import { modelIntelligenceService, ModelLivenessCard } from "./modelIntelligenceService.js";
import { liveModelDiscoveryService } from "./liveModelDiscoveryService.js";
import { extractImagesFromContent, extractTextFromContent } from "../../adapters/multimodalUtils.js";
import { NormalizedImagePart } from "../../adapters/types.js";
import { resolveRoutingChain } from "./routingMatrix.js";

const registry = new ProviderAdapterRegistry(true);

function isValidJsonObjectOrArray(text: string): boolean {
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
}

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
    return cleanText.trim();
  }

  /**
   * Dispatches a completion with 3-tier resilience:
   * 1. Rotates across ALL healthy keys for the same (provider, model) on 429/401/403
   * 2. Cascades to sibling models with independent quotas inside the same provider
   * 3. Fails over across all 5 providers with JSON contract validation & wall-clock deadline
   */
  public static async dispatch(req: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    liveModelDiscoveryService.triggerBackgroundRefreshIfStale();

    const modelHint = req.model || req.models?.[0] || "auto";
    const isJson = req.response_format?.type === "json_object";
    const prompt = this.formatPrompt(req);
    const images = this.extractImages(req);
    const hasImages = images.length > 0;
    const chain = this.buildCandidateChain(modelHint, req);
    const deadlineMs = Date.now() + (hasImages ? 26_000 : 22_000);
    const defaultThinkingBudget =
      req.thinking_budget !== undefined ? req.thinking_budget : hasImages && isJson ? 0 : undefined;

    let lastError: Error | null = null;
    let attemptedCandidates = 0;

    for (const rawCandidate of chain) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < 1_500) break;

      const upgradeRes = modelIntelligenceService.resolveAutoUpgrade(rawCandidate, !hasImages);
      const candidate = upgradeRes.candidate;

      if (!modelIntelligenceService.isModelHealthy(candidate.provider, candidate.model)) {
        continue;
      }

      const adapter = registry.getAdapter(candidate.provider);
      if (!adapter) continue;

      const triedKeys = new Set<string>();
      let transientErrorsOnModel = 0;

      while (deadlineMs - Date.now() >= 1_500) {
        const selectedKey = keyPoolManager.getNextKeyForModel(
          candidate.provider,
          candidate.model,
          triedKeys
        );
        if (!selectedKey) break;

        triedKeys.add(selectedKey.apiKey);
        attemptedCandidates++;

        const startTime = Date.now();
        const attemptCapMs = hasImages ? 14_000 : 12_000;
        const attemptTimeoutMs = Math.max(3_000, Math.min(attemptCapMs, deadlineMs - Date.now()));

        try {
          const result = await swarmSmoother.schedule(
            candidate.provider,
            async (keyInfo) => {
              const reqId = generateUUIDv7();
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
                  timeoutMs: attemptTimeoutMs,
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
            },
            Math.min(8_000, attemptTimeoutMs),
            () => selectedKey
          );

          const cleanText = this.sanitizeOutputText(result.outputText, isJson);
          if (!cleanText || (isJson && !isValidJsonObjectOrArray(cleanText))) {
            console.warn(
              `[FastDispatcher] Rejecting ${candidate.provider}/${candidate.model}: ${
                !cleanText ? "empty output" : "invalid JSON contract"
              }`
            );
            lastError = new Error(
              !cleanText
                ? `Empty response from ${candidate.provider}/${candidate.model}`
                : `Invalid JSON output from ${candidate.provider}/${candidate.model}`
            );
            // Move directly to next model instead of retrying same formatting quirk on sibling keys
            break;
          }

          const latencyMs = Date.now() - startTime;
          modelIntelligenceService.recordSuccess(candidate.provider, candidate.model, latencyMs);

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
          lastError = err instanceof Error ? err : new Error(String(err?.message || err));
          const fault = classifyErrorForKeyPool(err);

          if (fault?.isModelNotFound) {
            modelIntelligenceService.recordFailure(candidate.provider, candidate.model, err, latencyMs);
            console.warn(
              `[FastDispatcher] Model ${candidate.provider}/${candidate.model} not found — marking OUT_OF_SERVICE.`
            );
            break;
          }

          if (fault) {
            if (fault.reason === "AUTH_DEAD") {
              keyPoolManager.markAuthDead(candidate.provider, selectedKey.apiKey);
              console.warn(
                `[FastDispatcher] Key slot ${selectedKey.slot} for ${candidate.provider} marked AUTH_DEAD — rotating to next key.`
              );
            } else {
              keyPoolManager.markModelCooldown(
                candidate.provider,
                selectedKey.apiKey,
                candidate.model,
                fault.reason,
                fault.durationMs
              );
              console.warn(
                `[FastDispatcher] Key slot ${selectedKey.slot} for ${candidate.provider}/${candidate.model} -> ${fault.reason} (${Math.round(
                  fault.durationMs / 1000
                )}s) — rotating.`
              );
            }
            continue;
          }

          // Transient error (timeout / 5xx): avoid burning wall-clock across all keys of a slow provider
          transientErrorsOnModel++;
          const isTimeout = /timeout|timed out|abort/i.test(lastError.message);
          console.warn(
            `[FastDispatcher] Transient failure on ${candidate.provider}/${candidate.model} slot ${selectedKey.slot}: ${lastError.message}`
          );
          if (isTimeout || transientErrorsOnModel >= 2) {
            if (!isTimeout) {
              modelIntelligenceService.recordFailure(candidate.provider, candidate.model, err, latencyMs);
            }
            break;
          }
        }
      }
    }

    const earliestRetryAfterSec = keyPoolManager.getEarliestRetryAfterSec(
      chain.map((c) => ({ provider: c.provider, model: c.model }))
    );
    throw new AllProvidersExhaustedError(
      `All provider tiers exhausted (${attemptedCandidates} attempts). Last error: ${
        lastError?.message || "No healthy keys available"
      }`,
      earliestRetryAfterSec,
      attemptedCandidates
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
    const deadlineMs = Date.now() + 28_000;

    let lastError: Error | null = null;
    let attemptedCandidates = 0;

    for (const rawCandidate of chain) {
      if (deadlineMs - Date.now() < 1_500) break;

      const upgradeRes = modelIntelligenceService.resolveAutoUpgrade(rawCandidate, !hasImages);
      const candidate = upgradeRes.candidate;
      if (!modelIntelligenceService.isModelHealthy(candidate.provider, candidate.model)) {
        continue;
      }

      const adapter = registry.getAdapter(candidate.provider);
      if (!adapter) continue;

      const modelLabel = `${candidate.provider}/${candidate.model}`;
      const triedKeys = new Set<string>();
      let emittedAnyChunk = false;

      while (deadlineMs - Date.now() >= 1_500) {
        const selectedKey = keyPoolManager.getNextKeyForModel(
          candidate.provider,
          candidate.model,
          triedKeys
        );
        if (!selectedKey) break;

        triedKeys.add(selectedKey.apiKey);
        attemptedCandidates++;

        const startTime = Date.now();
        const attemptTimeoutMs = Math.max(5_000, Math.min(20_000, deadlineMs - Date.now()));

        try {
          const result = await swarmSmoother.schedule(
            candidate.provider,
            async (keyInfo) => {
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
                timeoutMs: attemptTimeoutMs,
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
            },
            Math.min(8_000, attemptTimeoutMs),
            () => selectedKey
          );

          const latencyMs = Date.now() - startTime;
          modelIntelligenceService.recordSuccess(candidate.provider, candidate.model, latencyMs);

          const actualCostUsd = this.estimateCostUsd(
            candidate.provider,
            candidate.model,
            result.usage.inputTokens,
            result.usage.outputTokens
          );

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
            billing: {
              provider: candidate.provider,
              model_used: candidate.model,
              prompt_tokens: result.usage.inputTokens,
              completion_tokens: result.usage.outputTokens,
              total_tokens: result.usage.totalTokens,
              actual_cost_usd: actualCostUsd,
            },
          };
        } catch (err: any) {
          const latencyMs = Date.now() - startTime;
          lastError = err instanceof Error ? err : new Error(String(err?.message || err));
          const fault = classifyErrorForKeyPool(err);

          if (fault?.isModelNotFound) {
            modelIntelligenceService.recordFailure(candidate.provider, candidate.model, err, latencyMs);
            break;
          }
          if (fault) {
            if (fault.reason === "AUTH_DEAD") {
              keyPoolManager.markAuthDead(candidate.provider, selectedKey.apiKey);
            } else {
              keyPoolManager.markModelCooldown(
                candidate.provider,
                selectedKey.apiKey,
                candidate.model,
                fault.reason,
                fault.durationMs
              );
            }
            if (emittedAnyChunk) break;
            continue;
          }

          if (emittedAnyChunk) break;
          break;
        }
      }

      // Cannot cleanly splice a different provider mid-sentence once bytes have streamed
      if (emittedAnyChunk) {
        break;
      }
    }

    const earliestRetryAfterSec = keyPoolManager.getEarliestRetryAfterSec(
      chain.map((c) => ({ provider: c.provider, model: c.model }))
    );
    throw new AllProvidersExhaustedError(
      `Streaming failed across provider tiers (${attemptedCandidates} attempts). Last error: ${
        lastError?.message || "No healthy keys available"
      }`,
      earliestRetryAfterSec,
      attemptedCandidates
    );
  }

  public static async probeModel(provider: string, model: string): Promise<ModelLivenessCard> {
    const key = keyPoolManager.getNextKeyForModel(provider, model) ?? keyPoolManager.getNextKey(provider);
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
    if (prov === "cloudflare" || prov === "apinex" || mdl.includes("free")) {
      return 0.0;
    }
    if (prov === "groq") {
      if (mdl.includes("120b") || mdl.includes("70b")) {
        return (inTokens * 0.59 + outTokens * 0.79) / 1_000_000;
      }
      return (inTokens * 0.05 + outTokens * 0.08) / 1_000_000;
    }
    if (prov === "gemini") {
      if (mdl.includes("pro")) {
        return (inTokens * 1.25 + outTokens * 5.0) / 1_000_000;
      }
      return (inTokens * 0.075 + outTokens * 0.3) / 1_000_000;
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
    return resolveRoutingChain(modelHint, req);
  }
}
