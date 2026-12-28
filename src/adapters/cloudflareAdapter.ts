import {
  ProviderAdapter,
  UnifiedRequest,
  UnifiedResponse,
  NormalizedProviderError,
  ProviderErrorCode,
} from "./types.js";
import { toOpenAIMultimodalContent } from "./multimodalUtils.js";
import { isDailyQuotaErrorMessage, parseRetryAfterMs } from "./retryHeaderUtils.js";

export class CloudflareProviderAdapter implements ProviderAdapter {
  public readonly providerId = "cloudflare";

  private simulatedFault: NormalizedProviderError | ProviderErrorCode | null = null;
  private faultSequence: (NormalizedProviderError | ProviderErrorCode | null)[] = [];
  private responseSequence: string[] = [];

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
  }

  public static resolveCloudflareModel(rawModelId: string, hasImages: boolean): string {
    const clean = (rawModelId || "").trim();
    if (hasImages || clean.includes("3.2-11b-vision")) {
      return "@cf/meta/llama-4-scout-17b-16e-instruct";
    }
    return clean || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  }

  private buildBody(
    request: UnifiedRequest,
    model: string,
    stream: boolean,
    includeJsonFormat: boolean
  ): Record<string, unknown> {
    const userContent = toOpenAIMultimodalContent(request.prompt, request.images);
    return {
      model,
      messages: [
        ...(request.systemInstruction ? [{ role: "system", content: request.systemInstruction }] : []),
        { role: "user", content: userContent },
      ],
      temperature: request.parameters?.temperature ?? 0.2,
      max_tokens: request.parameters?.maxOutputTokens ?? 1536,
      ...(stream ? { stream: true } : {}),
      ...(includeJsonFormat && request.parameters?.responseFormat === "json"
        ? { response_format: { type: "json_object" } }
        : {}),
    };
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

    const hasImages = Boolean(request.images && request.images.length > 0);
    const model = CloudflareProviderAdapter.resolveCloudflareModel(request.modelId, hasImages);

    if (!secretApiKey || secretApiKey === "simulated-test-key" || secretApiKey.startsWith("simulated-")) {
      const outputText =
        this.responseSequence.length > 0
          ? this.responseSequence.shift()!
          : request.parameters?.simulationResponse ||
            (request.parameters?.responseFormat === "json"
              ? JSON.stringify({ status: "ok", code: 200, model })
              : `[Cloudflare Simulated Response] Executed prompt: "${request.prompt.slice(0, 50)}"`);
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

    const accountId =
      request.parameters?.accountId || process.env.CLOUDFLARE_ACCOUNT_ID_1 || process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!accountId) {
      throw {
        code: ProviderErrorCode.INVALID_REQUEST,
        message: "Cloudflare account ID is missing",
        retryable: false,
        migrationRecommended: true,
      };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 30000);
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`;

    try {
      const primaryBody = this.buildBody(request, model, false, true);
      let oaiResponse = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secretApiKey}`,
        },
        body: JSON.stringify(primaryBody),
        signal: controller.signal,
      });

      // Fallback once without response_format if a Workers AI model rejects json_object
      if (oaiResponse.status === 400 && primaryBody.response_format) {
        const retryBody = this.buildBody(request, model, false, false);
        oaiResponse = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${secretApiKey}`,
          },
          body: JSON.stringify(retryBody),
          signal: controller.signal,
        });
      }

      const latencyMs = Date.now() - startTime;
      if (!oaiResponse.ok) {
        const errorBody = await oaiResponse.text().catch(() => "");
        const retryAfterMs = parseRetryAfterMs(oaiResponse.headers.get("retry-after"));
        throw { status: oaiResponse.status, statusText: oaiResponse.statusText, body: errorBody, retryAfterMs };
      }

      const data = (await oaiResponse.json()) as any;
      const outputText =
        data?.choices?.[0]?.message?.content ||
        data?.result?.response ||
        (typeof data?.result === "string" ? data.result : "");
      const inputTokens = data?.usage?.prompt_tokens ?? Math.ceil(request.prompt.length / 4);
      const outputTokens = data?.usage?.completion_tokens ?? Math.ceil(outputText.length / 4);

      return {
        requestId: request.requestId,
        outputText,
        rawResponse: data,
        usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
        latencyMs,
        finishReason: "stop",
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

    const accountId =
      request.parameters?.accountId || process.env.CLOUDFLARE_ACCOUNT_ID_1 || process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!accountId) {
      throw {
        code: ProviderErrorCode.INVALID_REQUEST,
        message: "Cloudflare account ID is missing",
        retryable: false,
        migrationRecommended: true,
      };
    }

    const startTime = Date.now();
    const hasImages = Boolean(request.images && request.images.length > 0);
    const model = CloudflareProviderAdapter.resolveCloudflareModel(request.modelId, hasImages);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 30000);
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`;

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${secretApiKey}`,
        },
        body: JSON.stringify(this.buildBody(request, model, true, false)),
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
            const delta = parsed?.choices?.[0]?.delta?.content ?? parsed?.response;
            if (typeof delta === "string" && delta.length > 0) {
              fullText += delta;
              onChunk(delta);
            }
            if (parsed?.usage) {
              inputTokens = parsed.usage.prompt_tokens ?? inputTokens;
              outputTokens = parsed.usage.completion_tokens ?? outputTokens;
            }
          } catch {
            // Skip malformed SSE frames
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
      return { code: ProviderErrorCode.TIMEOUT, message: "Cloudflare request timed out", retryable: true, migrationRecommended: true };
    }
    const status = error?.status;
    const body = String(error?.body || error?.message || "");
    const retryAfterMs = error?.retryAfterMs;

    if (status === 401 || status === 403 || /10000|Authentication error|Unauthorized/i.test(body)) {
      return { code: ProviderErrorCode.AUTHENTICATION, message: "Cloudflare token invalid or unauthorized", retryable: false, migrationRecommended: false, providerCode: "AUTH_ERROR" };
    }
    if (status === 429 || /rate limit|quota|neurons/i.test(body)) {
      const isDaily = isDailyQuotaErrorMessage(body);
      return {
        code: isDaily ? ProviderErrorCode.QUOTA_EXHAUSTED : ProviderErrorCode.RATE_LIMIT,
        message: isDaily ? "Cloudflare Workers AI daily quota exhausted" : "Cloudflare Workers AI rate limit reached",
        retryable: !isDaily,
        migrationRecommended: true,
        retryAfterMs: retryAfterMs || (isDaily ? 2 * 60 * 60 * 1000 : 15_000),
        providerCode: isDaily ? "QUOTA_EXHAUSTED" : "RATE_LIMIT",
      };
    }
    if (status === 404 || /model not found|7000/i.test(body)) {
      return { code: ProviderErrorCode.MODEL_NOT_FOUND, message: "Cloudflare AI model not found", retryable: false, migrationRecommended: true, providerCode: "MODEL_NOT_FOUND" };
    }
    if (status === 503) {
      return { code: ProviderErrorCode.SERVICE_UNAVAILABLE, message: "Cloudflare Workers AI unavailable", retryable: true, migrationRecommended: true, providerCode: "UNAVAILABLE" };
    }
    if (status && status >= 500) {
      return { code: ProviderErrorCode.SERVER_ERROR, message: `Cloudflare server error (${status})`, retryable: true, migrationRecommended: true, providerCode: "SERVER_ERROR" };
    }
    return { code: ProviderErrorCode.UNKNOWN, message: `Cloudflare error: ${body.slice(0, 100)}`, retryable: false, migrationRecommended: true };
  }

  private createError(code: ProviderErrorCode): NormalizedProviderError {
    return {
      code,
      message: `Cloudflare simulated fault: ${code}`,
      retryable: code === ProviderErrorCode.RATE_LIMIT || code === ProviderErrorCode.TIMEOUT,
      migrationRecommended: true,
    };
  }
}
