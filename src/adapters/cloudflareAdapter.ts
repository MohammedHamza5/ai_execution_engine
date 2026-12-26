import {
  ProviderAdapter,
  UnifiedRequest,
  UnifiedResponse,
  NormalizedProviderError,
  ProviderErrorCode,
} from "./types.js";
import { toOpenAIMultimodalContent } from "./multimodalUtils.js";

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
    if (hasImages) {
      if (clean.includes("vision") || clean.includes("llama-4-scout")) {
        return clean;
      }
      return "@cf/meta/llama-4-scout-17b-16e-instruct";
    }
    return clean || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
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

    try {
      // Use Cloudflare Workers AI OpenAI-compatible chat completions endpoint for unified text & vision support
      const userContent = toOpenAIMultimodalContent(request.prompt, request.images);
      const oaiResponse = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${secretApiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              ...(request.systemInstruction ? [{ role: "system", content: request.systemInstruction }] : []),
              { role: "user", content: userContent },
            ],
            temperature: request.parameters?.temperature ?? 0.2,
            max_tokens: request.parameters?.maxOutputTokens ?? 1536,
            ...(request.parameters?.responseFormat === "json"
              ? { response_format: { type: "json_object" } }
              : {}),
          }),
          signal: controller.signal,
        }
      );

      const latencyMs = Date.now() - startTime;
      if (!oaiResponse.ok) {
        const errorBody = await oaiResponse.text().catch(() => "");
        throw { status: oaiResponse.status, statusText: oaiResponse.statusText, body: errorBody };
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

  public normalizeError(error: any): NormalizedProviderError {
    if (error?.code && Object.values(ProviderErrorCode).includes(error.code)) {
      return error as NormalizedProviderError;
    }
    if (error?.name === "AbortError") {
      return { code: ProviderErrorCode.TIMEOUT, message: "Cloudflare request timed out", retryable: true, migrationRecommended: true };
    }
    const status = error?.status;
    const body = String(error?.body || error?.message || "");

    if (status === 401 || status === 403 || /10000|Authentication error|Unauthorized/i.test(body)) {
      return { code: ProviderErrorCode.AUTHENTICATION, message: "Cloudflare token invalid or unauthorized", retryable: false, migrationRecommended: false, providerCode: "AUTH_ERROR" };
    }
    if (status === 429 || /rate limit|quota/i.test(body)) {
      return { code: ProviderErrorCode.RATE_LIMIT, message: "Cloudflare Workers AI rate limit reached", retryable: true, migrationRecommended: true, retryAfterMs: 5000, providerCode: "RATE_LIMIT" };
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
