import {
  ProviderAdapter,
  UnifiedRequest,
  UnifiedResponse,
  NormalizedProviderError,
  ProviderErrorCode,
  NormalizedImagePart,
} from "./types.js";
import { GeminiErrorNormalizer } from "./geminiErrorNormalizer.js";
import { parseRetryAfterMs } from "./retryHeaderUtils.js";

const RETIRED_GEMINI_SLUGS = new Set([
  "",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
  "gemini-2.0-flash",
  "gemini-1.5-flash",
  "gemini-1.5-pro",
]);

export class GeminiProviderAdapter implements ProviderAdapter {
  public readonly providerId = "gemini";

  private simulatedFault: NormalizedProviderError | ProviderErrorCode | null = null;
  private faultSequence: (NormalizedProviderError | ProviderErrorCode | null)[] = [];
  private resourceFaults: Map<string, NormalizedProviderError | ProviderErrorCode> = new Map();
  private responseSequence: string[] = [];
  public lastCapturedPayload: Record<string, unknown> | null = null;

  public static createNormalizedError = GeminiErrorNormalizer.createNormalizedError;
  public normalizeError = GeminiErrorNormalizer.normalize;

  public setSimulatedFault(fault: NormalizedProviderError | ProviderErrorCode | null): void {
    this.simulatedFault = fault;
  }

  public setFaultSequence(faults: (NormalizedProviderError | ProviderErrorCode | null)[]): void {
    this.faultSequence = [...faults];
  }

  public setResourceFault(resourceId: string, fault: NormalizedProviderError | ProviderErrorCode): void {
    this.resourceFaults.set(resourceId, fault);
  }

  public setResponseSequence(responses: string[]): void {
    this.responseSequence = [...responses];
  }

  public resetSimulation(): void {
    this.simulatedFault = null;
    this.faultSequence = [];
    this.responseSequence = [];
    this.resourceFaults.clear();
    this.lastCapturedPayload = null;
  }

  public static resolveGeminiModelId(rawModelId: string): string {
    const stripped = rawModelId.includes("/") ? rawModelId.split("/").pop()! : rawModelId;
    const clean = (stripped || "gemini-3.5-flash-lite").trim().toLowerCase();

    if (RETIRED_GEMINI_SLUGS.has(clean)) {
      return "gemini-3.5-flash-lite";
    }
    return clean;
  }

  private async buildGeminiParts(
    prompt: string,
    images?: readonly NormalizedImagePart[],
    signal?: AbortSignal
  ): Promise<Array<Record<string, unknown>>> {
    const parts: Array<Record<string, unknown>> = [];

    if (images && images.length > 0) {
      for (const img of images) {
        if (img.base64Data) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.base64Data,
            },
          });
        } else if (img.url) {
          const imgRes = await fetch(img.url, { signal });
          if (!imgRes.ok) {
            throw new Error(`Failed to fetch remote image URL (${imgRes.status})`);
          }
          const contentType = (imgRes.headers.get("content-type") || img.mimeType || "image/jpeg").split(";")[0].trim();
          const buf = Buffer.from(await imgRes.arrayBuffer());
          parts.push({
            inlineData: {
              mimeType: contentType,
              data: buf.toString("base64"),
            },
          });
        }
      }
    }

    parts.push({ text: prompt });
    return parts;
  }

  private buildRequestBody(
    request: UnifiedRequest,
    model: string,
    parts: Array<Record<string, unknown>>,
    includeThinkingConfig = true
  ): Record<string, unknown> {
    const generationConfig: Record<string, unknown> = {
      temperature: request.parameters?.temperature ?? 0.2,
      maxOutputTokens: request.parameters?.maxOutputTokens ?? 2048,
      ...(request.parameters?.responseFormat === "json"
        ? { responseMimeType: "application/json" }
        : {}),
    };

    // Use thinkingLevel for Gemini 4 / Helium (thinkingBudget triggers HTTP 400 on Gemini 4)
    if (includeThinkingConfig) {
      if (model === "gemini-helium" || model.startsWith("gemini-4")) {
        generationConfig.thinkingConfig = {
          thinkingLevel: "low",
        };
      } else if (
        request.parameters?.thinkingBudget !== undefined &&
        !model.includes("lite") &&
        !model.includes("gemma")
      ) {
        generationConfig.thinkingConfig = {
          thinkingBudget: request.parameters.thinkingBudget,
        };
      }
    }

    const body: Record<string, unknown> = {
      contents: [{ role: "user", parts }],
      generationConfig,
    };

    if (request.systemInstruction && request.systemInstruction.trim().length > 0) {
      body.systemInstruction = {
        parts: [{ text: request.systemInstruction.trim() }],
      };
    }

    this.lastCapturedPayload = body;
    return body;
  }

  private static buildFallbackChain(primaryModel: string): string[] {
    const chain = [primaryModel];
    for (const fallback of ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]) {
      if (!chain.includes(fallback)) chain.push(fallback);
    }
    return chain;
  }

  public async execute(request: UnifiedRequest, secretApiKey?: string): Promise<UnifiedResponse> {
    const startTime = Date.now();

    const targetFault =
      request.parameters?.simulationFault ||
      (this.faultSequence.length > 0 ? this.faultSequence.shift() : null) ||
      (this.resourceFaults.has(request.resourceId) ? this.resourceFaults.get(request.resourceId) : null) ||
      this.simulatedFault;

    if (targetFault) {
      throw typeof targetFault === "string"
        ? GeminiErrorNormalizer.createNormalizedError(targetFault)
        : targetFault;
    }

    const primaryModel = GeminiProviderAdapter.resolveGeminiModelId(request.modelId);

    if (!secretApiKey || secretApiKey === "simulated-test-key" || secretApiKey.startsWith("simulated-")) {
      const simParts = await this.buildGeminiParts(request.prompt, request.images);
      this.buildRequestBody(request, primaryModel, simParts);

      const outputText =
        this.responseSequence.length > 0
          ? this.responseSequence.shift()!
          : request.parameters?.simulationResponse ||
            (request.parameters?.responseFormat === "json"
              ? JSON.stringify({
                  status: "ok",
                  code: 200,
                  hasSystemInstruction: Boolean(request.systemInstruction),
                  imageCount: request.images?.length ?? 0,
                })
              : `[Gemini Simulated Response] Executed prompt: "${request.prompt.slice(0, 50)}"`);

      const imageTokens = (request.images?.length ?? 0) * 258;
      const inputTokens = Math.ceil(request.prompt.length / 4) + imageTokens;
      return {
        requestId: request.requestId,
        outputText,
        usage: {
          inputTokens,
          outputTokens: 25,
          totalTokens: inputTokens + 25,
        },
        latencyMs: Date.now() - startTime,
        finishReason: "stop",
      };
    }

    const modelsToTry = GeminiProviderAdapter.buildFallbackChain(primaryModel);
    const totalTimeoutMs = request.timeoutMs || 24000;
    const outerController = new AbortController();
    const outerTimer = setTimeout(() => outerController.abort(), totalTimeoutMs);

    try {
      const parts = await this.buildGeminiParts(request.prompt, request.images, outerController.signal);
      let lastErr: unknown = null;

      for (let i = 0; i < modelsToTry.length; i++) {
        const model = modelsToTry[i];
        const isLast = i === modelsToTry.length - 1;
        const perModelTimeout = isLast ? Math.max(8000, totalTimeoutMs - (Date.now() - startTime)) : 9000;
        const attemptCtrl = new AbortController();
        const onOuterAbort = () => attemptCtrl.abort();
        outerController.signal.addEventListener("abort", onOuterAbort, { once: true });
        const attemptTimer = setTimeout(() => attemptCtrl.abort(), perModelTimeout);

        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          let body = this.buildRequestBody(request, model, parts, true);

          let response = await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": secretApiKey,
            },
            body: JSON.stringify(body),
            signal: attemptCtrl.signal,
          });

          // If model rejected thinkingConfig with 400, retry immediately without thinkingConfig
          if (response.status === 400 && (body.generationConfig as any)?.thinkingConfig) {
            body = this.buildRequestBody(request, model, parts, false);
            response = await fetch(url, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": secretApiKey,
              },
              body: JSON.stringify(body),
              signal: attemptCtrl.signal,
            });
          }

          const latencyMs = Date.now() - startTime;

          if (!response.ok) {
            const errorBody = await response.text().catch(() => "");
            const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
            lastErr = { status: response.status, statusText: response.statusText, body: errorBody, retryAfterMs };
            // Automatically cascade to fast-lite siblings on 404 (retired) or 503/429 (demand spike)
            if (!isLast && (response.status === 404 || response.status === 503 || response.status === 429)) {
              continue;
            }
            throw lastErr;
          }

          const data = (await response.json()) as any;
          const candidate = data?.candidates?.[0];
          const outParts = candidate?.content?.parts || [];
          const outputText = outParts
            .filter((p: any) => !p.thought)
            .map((p: any) => p.text || "")
            .join("")
            .trim();

          const imageTokens = (request.images?.length ?? 0) * 258;
          const inputTokens =
            data?.usageMetadata?.promptTokenCount ?? Math.ceil(request.prompt.length / 4) + imageTokens;
          const outputTokens =
            data?.usageMetadata?.candidatesTokenCount ?? Math.ceil(outputText.length / 4);

          return {
            requestId: request.requestId,
            outputText,
            rawResponse: data,
            usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
            latencyMs,
            finishReason:
              candidate?.finishReason === "STOP"
                ? "stop"
                : candidate?.finishReason?.toLowerCase() || "unknown",
          };
        } catch (attemptErr: any) {
          lastErr = attemptErr;
          if (!isLast && !outerController.signal.aborted) {
            continue;
          }
          throw attemptErr;
        } finally {
          clearTimeout(attemptTimer);
          outerController.signal.removeEventListener("abort", onOuterAbort);
        }
      }

      throw lastErr || new Error("Gemini execution failed");
    } catch (err: any) {
      throw GeminiErrorNormalizer.normalize(err);
    } finally {
      clearTimeout(outerTimer);
    }
  }

  public async executeStream(
    request: UnifiedRequest,
    secretApiKey: string | undefined,
    onChunk: (deltaText: string) => void
  ): Promise<UnifiedResponse> {
    if (!secretApiKey || secretApiKey === "simulated-test-key" || secretApiKey.startsWith("simulated-")) {
      const res = await this.execute(request, secretApiKey);
      for (const part of res.outputText.split(/(\s+)/)) {
        if (part) onChunk(part);
      }
      return res;
    }

    const startTime = Date.now();
    const modelsToTry = GeminiProviderAdapter.buildFallbackChain(
      GeminiProviderAdapter.resolveGeminiModelId(request.modelId)
    );
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 30000);

    try {
      const parts = await this.buildGeminiParts(request.prompt, request.images, controller.signal);
      let response: Response | null = null;
      let lastErr: unknown = null;

      for (let i = 0; i < modelsToTry.length; i++) {
        const model = modelsToTry[i];
        const body = this.buildRequestBody(request, model, parts, false);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
        const r = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": secretApiKey,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (r.ok && r.body) {
          response = r;
          break;
        }
        const errorBody = await r.text().catch(() => "");
        const retryAfterMs = parseRetryAfterMs(r.headers.get("retry-after"));
        lastErr = { status: r.status, statusText: r.statusText, body: errorBody, retryAfterMs };
        if (r.status !== 404 && r.status !== 503 && r.status !== 429) {
          break;
        }
      }

      if (!response || !response.body) {
        throw lastErr || { status: 503, statusText: "Service Unavailable", body: "Gemini stream unavailable" };
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let fullText = "";
      let inputTokens = 0;
      let outputTokens = 0;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === "[DONE]") continue;
          try {
            const parsed = JSON.parse(dataStr);
            const cParts = parsed?.candidates?.[0]?.content?.parts || [];
            for (const p of cParts) {
              if (!p.thought && typeof p.text === "string" && p.text.length > 0) {
                fullText += p.text;
                onChunk(p.text);
              }
            }
            if (parsed?.usageMetadata) {
              inputTokens = parsed.usageMetadata.promptTokenCount ?? inputTokens;
              outputTokens = parsed.usageMetadata.candidatesTokenCount ?? outputTokens;
            }
          } catch {
            // Skip partial JSON frames
          }
        }
      }

      const estIn = inputTokens || Math.ceil(request.prompt.length / 4);
      const estOut = outputTokens || Math.ceil(fullText.length / 4);

      return {
        requestId: request.requestId,
        outputText: fullText,
        usage: { inputTokens: estIn, outputTokens: estOut, totalTokens: estIn + estOut },
        latencyMs: Date.now() - startTime,
        finishReason: "stop",
      };
    } catch (err: any) {
      throw GeminiErrorNormalizer.normalize(err);
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
