import {
  ProviderAdapter,
  UnifiedRequest,
  UnifiedResponse,
  NormalizedProviderError,
  ProviderErrorCode,
} from "./types.js";
import { toOpenAIMultimodalContent } from "./multimodalUtils.js";
import { isDailyQuotaErrorMessage, parseRetryAfterMs } from "./retryHeaderUtils.js";

const RETIRED_GROQ_TO_QWEN = new Set([
  "",
  "llama-3.3-70b-versatile",
  "llama-3.3-70b",
  "llama-3-70b-8192",
  "mixtral-8x7b-32768",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "llama-3.2-11b-vision-preview",
  "llama-3.2-90b-vision-preview",
]);

const RETIRED_GROQ_TO_FAST_20B = new Set([
  "llama-3.1-8b-instant",
  "llama-3.1-8b",
  "llama-3-8b-8192",
]);

export class GroqProviderAdapter implements ProviderAdapter {
  public readonly providerId = "groq";

  private simulatedFault: NormalizedProviderError | ProviderErrorCode | null = null;
  private faultSequence: (NormalizedProviderError | ProviderErrorCode | null)[] = [];
  private responseSequence: string[] = [];
  public lastCapturedPayload: Record<string, unknown> | null = null;

  public setSimulatedFault(fault: NormalizedProviderError | ProviderErrorCode | null): void {
    this.simulatedFault = fault;
  }

  public setFaultSequence(faults: (NormalizedProviderError | ProviderErrorCode | null)[]): void {
    this.faultSequence = [...faults];
  }

  public setResponseSequence(responses: string[]): void {
    this.responseSequence = [...responses];
  }

  public resetSimulation(): void {
    this.simulatedFault = null;
    this.faultSequence = [];
    this.responseSequence = [];
    this.lastCapturedPayload = null;
  }

  public static resolveGroqModelId(rawModelId: string, hasImages: boolean): string {
    const clean = (rawModelId || "").trim();
    if (hasImages) {
      // Live verified Dec 2026 Groq multimodal vision flagship: qwen/qwen3.8-27b (~2.1s JSON vision)
      if (clean.includes("qwen3.8") || clean.includes("vision")) {
        if (!RETIRED_GROQ_TO_QWEN.has(clean)) {
          return clean;
        }
      }
      return "qwen/qwen3.8-27b";
    }

    if (RETIRED_GROQ_TO_QWEN.has(clean)) {
      return "qwen/qwen3.8-27b";
    }
    if (RETIRED_GROQ_TO_FAST_20B.has(clean)) {
      return "openai/gpt-oss-20b";
    }
    return clean;
  }

  private buildRequestBody(request: UnifiedRequest, stream: boolean): { model: string; body: Record<string, unknown> } {
    const hasImages = Boolean(request.images && request.images.length > 0);
    const model = GroqProviderAdapter.resolveGroqModelId(request.modelId, hasImages);
    const userContent = toOpenAIMultimodalContent(request.prompt, request.images);

    const requestedMax = request.parameters?.maxOutputTokens ?? 2048;
    // Reasoning models (gpt-oss-120b / gpt-oss-20b / qwen3.8) include internal thinking tokens in max_tokens
    const effectiveMaxTokens =
      model.includes("gpt-oss") || model.includes("qwen")
        ? Math.max(requestedMax, 1024)
        : requestedMax;

    const body: Record<string, unknown> = {
      model,
      messages: [
        ...(request.systemInstruction ? [{ role: "system", content: request.systemInstruction }] : []),
        { role: "user", content: userContent },
      ],
      temperature: request.parameters?.temperature ?? 0.2,
      max_tokens: effectiveMaxTokens,
      ...(stream ? { stream: true } : {}),
      ...(request.parameters?.responseFormat === "json" && !model.includes("allam")
        ? { response_format: { type: "json_object" } }
        : {}),
    };

    this.lastCapturedPayload = body;
    return { model, body };
  }

  public async execute(request: UnifiedRequest, secretApiKey?: string): Promise<UnifiedResponse> {
    const startTime = Date.now();

    const targetFault =
      request.parameters?.simulationFault ||
      (this.faultSequence.length > 0 ? this.faultSequence.shift() : null) ||
      this.simulatedFault;
    if (targetFault) {
      throw typeof targetFault === "string" ? this.createError(targetFault) : targetFault;
    }

    const { body } = this.buildRequestBody(request, false);

    if (!secretApiKey || secretApiKey === "simulated-test-key" || secretApiKey.startsWith("simulated-")) {
      const outputText =
        this.responseSequence.length > 0
          ? this.responseSequence.shift()!
          : request.parameters?.simulationResponse ||
            (request.parameters?.responseFormat === "json"
              ? JSON.stringify({
                  status: "ok",
                  code: 200,
                  model: body.model,
                  imageCount: request.images?.length ?? 0,
                })
              : `[Groq Simulated Response] Executed prompt: "${request.prompt.slice(0, 50)}"`);
      const inputTokens = Math.ceil(request.prompt.length / 4) + (request.images?.length ?? 0) * 256;
      const outputTokens = Math.ceil(outputText.length / 4);
      return {
        requestId: request.requestId,
        outputText,
        usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
        latencyMs: Date.now() - startTime,
        finishReason: "stop",
      };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 22000);

    try {
      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secretApiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - startTime;
      if (!response.ok) {
        const errorBody = await response.text().catch(() => "");
        const retryAfterMs =
          parseRetryAfterMs(response.headers.get("retry-after")) ??
          parseRetryAfterMs(response.headers.get("x-ratelimit-reset-requests")) ??
          parseRetryAfterMs(response.headers.get("x-ratelimit-reset-tokens"));
        throw { status: response.status, statusText: response.statusText, body: errorBody, retryAfterMs };
      }

      const data = (await response.json()) as any;
      const choice = data?.choices?.[0];
      const outputText = String(choice?.message?.content ?? "").trim();
      if (!outputText) {
        throw { status: 502, statusText: "Empty response", body: "Groq returned empty completion content" };
      }
      const inputTokens = data?.usage?.prompt_tokens ?? Math.ceil(request.prompt.length / 4);
      const outputTokens = data?.usage?.completion_tokens ?? Math.ceil(outputText.length / 4);

      return {
        requestId: request.requestId,
        outputText,
        rawResponse: data,
        usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
        latencyMs,
        finishReason: choice?.finish_reason === "stop" ? "stop" : "unknown",
      };
    } catch (err: any) {
      throw this.normalizeError(err);
    } finally {
      clearTimeout(timeoutId);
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
    const { body } = this.buildRequestBody(request, true);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 25000);

    try {
      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secretApiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const errorBody = await response.text().catch(() => "");
        const retryAfterMs =
          parseRetryAfterMs(response.headers.get("retry-after")) ??
          parseRetryAfterMs(response.headers.get("x-ratelimit-reset-requests")) ??
          parseRetryAfterMs(response.headers.get("x-ratelimit-reset-tokens"));
        throw { status: response.status, statusText: response.statusText, body: errorBody, retryAfterMs };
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
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              fullText += delta;
              onChunk(delta);
            }
            const usage = parsed?.x_groq?.usage || parsed?.usage;
            if (usage) {
              inputTokens = usage.prompt_tokens ?? inputTokens;
              outputTokens = usage.completion_tokens ?? outputTokens;
            }
          } catch {
            // Ignore malformed SSE lines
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
      throw this.normalizeError(err);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  public normalizeError(error: any): NormalizedProviderError {
    if (error?.code && Object.values(ProviderErrorCode).includes(error.code)) {
      return error as NormalizedProviderError;
    }
    if (error?.name === "AbortError") {
      return { code: ProviderErrorCode.TIMEOUT, message: "Groq request timed out", retryable: true, migrationRecommended: true };
    }
    const status = error?.status;
    const body = String(error?.body || error?.message || "");
    const retryAfterMs = error?.retryAfterMs;

    if (status === 401 || status === 403 || /invalid_api_key|unauthorized/i.test(body)) {
      return { code: ProviderErrorCode.AUTHENTICATION, message: "Groq credential invalid or unauthorized", retryable: false, migrationRecommended: false, providerCode: "INVALID_API_KEY" };
    }
    if (status === 429 || /rate_limit_exceeded|tokens_per_minute|requests_per_minute|\btpm\b|\brpm\b|\btpd\b|\brpd\b/i.test(body)) {
      const isQuota = isDailyQuotaErrorMessage(body);
      return {
        code: isQuota ? ProviderErrorCode.QUOTA_EXHAUSTED : ProviderErrorCode.RATE_LIMIT,
        message: isQuota ? "Groq daily quota exhausted" : "Groq rate limit exceeded",
        retryable: !isQuota,
        migrationRecommended: true,
        retryAfterMs: retryAfterMs || (isQuota ? 2 * 60 * 60 * 1000 : 15_000),
        providerCode: isQuota ? "QUOTA_EXHAUSTED" : "RATE_LIMIT_EXCEEDED",
      };
    }
    if (status === 404 || /model_not_found/i.test(body)) {
      return { code: ProviderErrorCode.MODEL_NOT_FOUND, message: "Groq model not found", retryable: false, migrationRecommended: true, providerCode: "MODEL_NOT_FOUND" };
    }
    if (status === 503) {
      return { code: ProviderErrorCode.SERVICE_UNAVAILABLE, message: "Groq service temporarily unavailable", retryable: true, migrationRecommended: true, providerCode: "SERVICE_UNAVAILABLE" };
    }
    if (status && status >= 500) {
      return { code: ProviderErrorCode.SERVER_ERROR, message: `Groq server error (${status})`, retryable: true, migrationRecommended: true, providerCode: "SERVER_ERROR" };
    }
    return { code: ProviderErrorCode.UNKNOWN, message: `Groq error: ${body.slice(0, 100)}`, retryable: false, migrationRecommended: true };
  }

  private createError(code: ProviderErrorCode): NormalizedProviderError {
    return {
      code,
      message: `Groq simulated fault: ${code}`,
      retryable: code === ProviderErrorCode.RATE_LIMIT || code === ProviderErrorCode.TIMEOUT,
      migrationRecommended: true,
    };
  }
}
