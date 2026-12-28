import {
  ProviderAdapter,
  UnifiedRequest,
  UnifiedResponse,
  NormalizedProviderError,
  ProviderErrorCode,
} from "./types.js";
import { toOpenAIMultimodalContent } from "./multimodalUtils.js";
import { isDailyQuotaErrorMessage, parseRetryAfterMs } from "./retryHeaderUtils.js";

export class OpenRouterProviderAdapter implements ProviderAdapter {
  public readonly providerId = "openrouter";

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

  public static resolveOpenRouterModel(rawModelId: string, hasImages: boolean): string {
    const clean = (rawModelId || "").trim();
    if (hasImages) {
      if (
        clean === "openrouter/free" ||
        clean.includes("vl") ||
        clean.includes("vision") ||
        clean.includes("gemma-3") ||
        clean.includes("gemma-4") ||
        clean.includes("nemotron")
      ) {
        return clean;
      }
      return "openrouter/free";
    }
    if (!clean || clean === "liquid/lfm-2.5-2.6b:free" || clean === "deepseek/deepseek-r1:free") {
      return "openrouter/free";
    }
    return clean;
  }

  private buildRequestBody(
    request: UnifiedRequest,
    stream: boolean,
    includeJsonFormat: boolean
  ): Record<string, unknown> {
    const hasImages = Boolean(request.images && request.images.length > 0);
    const model = OpenRouterProviderAdapter.resolveOpenRouterModel(request.modelId, hasImages);
    const userContent = toOpenAIMultimodalContent(request.prompt, request.images);

    const body: Record<string, unknown> = {
      model,
      messages: [
        ...(request.systemInstruction ? [{ role: "system", content: request.systemInstruction }] : []),
        { role: "user", content: userContent },
      ],
      temperature: request.parameters?.temperature ?? 0.2,
      max_tokens: request.parameters?.maxOutputTokens ?? 2048,
      ...(stream ? { stream: true } : {}),
      ...(includeJsonFormat && request.parameters?.responseFormat === "json" && !model.includes("deepseek-r1")
        ? { response_format: { type: "json_object" } }
        : {}),
    };
    this.lastCapturedPayload = body;
    return body;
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

    const body = this.buildRequestBody(request, false, true);

    if (!secretApiKey || secretApiKey === "simulated-test-key" || secretApiKey.startsWith("simulated-")) {
      const outputText =
        this.responseSequence.length > 0
          ? this.responseSequence.shift()!
          : request.parameters?.simulationResponse ||
            (request.parameters?.responseFormat === "json"
              ? JSON.stringify({ status: "ok", code: 200, model: body.model })
              : `[OpenRouter Simulated Response] Executed prompt: "${request.prompt.slice(0, 50)}"`);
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
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 30000);

    try {
      let response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secretApiKey}`,
          "HTTP-Referer": "https://korvia-app.web.app",
          "X-Title": "KORVIA AI Execution Engine",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      // Some free OpenRouter endpoints reject response_format with 400; retry once cleanly without it
      if (response.status === 400 && body.response_format) {
        const retryBody = this.buildRequestBody(request, false, false);
        response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${secretApiKey}`,
            "HTTP-Referer": "https://korvia-app.web.app",
            "X-Title": "KORVIA AI Execution Engine",
          },
          body: JSON.stringify(retryBody),
          signal: controller.signal,
        });
      }

      const latencyMs = Date.now() - startTime;
      if (!response.ok) {
        const errorBody = await response.text().catch(() => "");
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        throw { status: response.status, statusText: response.statusText, body: errorBody, retryAfterMs };
      }

      const data = (await response.json()) as any;
      const choice = data?.choices?.[0];
      const outputText = choice?.message?.content ?? "";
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
    const body = this.buildRequestBody(request, true, false);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 35000);

    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secretApiKey}`,
          "HTTP-Referer": "https://korvia-app.web.app",
          "X-Title": "KORVIA AI Execution Engine",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const errorBody = await response.text().catch(() => "");
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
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
            if (parsed?.usage) {
              inputTokens = parsed.usage.prompt_tokens ?? inputTokens;
              outputTokens = parsed.usage.completion_tokens ?? outputTokens;
            }
          } catch {
            // Skip partial frames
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
      return { code: ProviderErrorCode.TIMEOUT, message: "OpenRouter request timed out", retryable: true, migrationRecommended: true };
    }
    const status = error?.status;
    const body = String(error?.body || error?.message || "");
    const retryAfterMs = error?.retryAfterMs;

    if (status === 401 || status === 403 || /unauthorized|invalid_api_key/i.test(body)) {
      return { code: ProviderErrorCode.AUTHENTICATION, message: "OpenRouter credential invalid or unauthorized", retryable: false, migrationRecommended: false, providerCode: "UNAUTHORIZED" };
    }
    if (status === 429 || /rate limit|quota exceeded|free tier limit|free-models-per-day|temporarily rate/i.test(body)) {
      const isQuota = isDailyQuotaErrorMessage(body);
      return {
        code: isQuota ? ProviderErrorCode.QUOTA_EXHAUSTED : ProviderErrorCode.RATE_LIMIT,
        message: isQuota ? "OpenRouter daily quota exhausted" : "OpenRouter rate limit reached",
        retryable: !isQuota,
        migrationRecommended: true,
        retryAfterMs: retryAfterMs || (isQuota ? 2 * 60 * 60 * 1000 : 15_000),
        providerCode: isQuota ? "QUOTA_EXHAUSTED" : "RATE_LIMIT",
      };
    }
    if (status === 404 || /model not found|no endpoints|unavailable for free/i.test(body)) {
      return { code: ProviderErrorCode.MODEL_NOT_FOUND, message: "OpenRouter model not found or unavailable for free", retryable: false, migrationRecommended: true, providerCode: "MODEL_NOT_FOUND" };
    }
    if (status === 503) {
      return { code: ProviderErrorCode.SERVICE_UNAVAILABLE, message: "OpenRouter upstream unavailable", retryable: true, migrationRecommended: true, providerCode: "SERVICE_UNAVAILABLE" };
    }
    if (status && status >= 500) {
      return { code: ProviderErrorCode.SERVER_ERROR, message: `OpenRouter server error (${status})`, retryable: true, migrationRecommended: true, providerCode: "SERVER_ERROR" };
    }
    return { code: ProviderErrorCode.UNKNOWN, message: `OpenRouter error: ${body.slice(0, 100)}`, retryable: false, migrationRecommended: true };
  }

  private createError(code: ProviderErrorCode): NormalizedProviderError {
    return {
      code,
      message: `OpenRouter simulated fault: ${code}`,
      retryable: code === ProviderErrorCode.RATE_LIMIT || code === ProviderErrorCode.TIMEOUT,
      migrationRecommended: true,
    };
  }
}
