import {
  ProviderAdapter,
  UnifiedRequest,
  UnifiedResponse,
  NormalizedProviderError,
  ProviderErrorCode,
  NormalizedImagePart,
} from "./types.js";
import { GeminiErrorNormalizer } from "./geminiErrorNormalizer.js";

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
    const clean = (stripped || "gemini-2.5-flash").trim().toLowerCase();

    if (clean === "gemini-3.8-flash" || clean === "gemini-1.5-flash" || clean === "gemini-1.5-pro") {
      return "gemini-2.5-flash";
    }
    if (clean === "gemini-2.5-flash" || clean === "gemini-2.5-flash-lite" || clean === "gemini-2.0-flash" || clean === "gemini-flash-latest") {
      return clean;
    }
    return clean || "gemini-2.5-flash";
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
    parts: Array<Record<string, unknown>>
  ): Record<string, unknown> {
    const generationConfig: Record<string, unknown> = {
      temperature: request.parameters?.temperature ?? 0.2,
      maxOutputTokens: request.parameters?.maxOutputTokens ?? 2048,
      ...(request.parameters?.responseFormat === "json"
        ? { responseMimeType: "application/json" }
        : {}),
    };

    if (
      request.parameters?.thinkingBudget !== undefined &&
      (model.includes("2.5") || model === "gemini-flash-latest")
    ) {
      generationConfig.thinkingConfig = {
        thinkingBudget: request.parameters.thinkingBudget,
      };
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

    const modelsToTry =
      primaryModel === "gemini-flash-latest"
        ? ["gemini-flash-latest", "gemini-2.0-flash"]
        : [primaryModel, "gemini-flash-latest"];

    const controller = new AbortController();
    const timeoutMs = request.timeoutMs || 30000;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const parts = await this.buildGeminiParts(request.prompt, request.images, controller.signal);
      let lastErr: unknown = null;

      for (const model of modelsToTry) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(secretApiKey)}`;
        const body = this.buildRequestBody(request, model, parts);

        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        const latencyMs = Date.now() - startTime;

        if (!response.ok) {
          const errorBody = await response.text().catch(() => "");
          lastErr = { status: response.status, statusText: response.statusText, body: errorBody };
          if (response.status === 404 && model !== modelsToTry[modelsToTry.length - 1]) {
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
      }

      throw lastErr || new Error("Gemini execution failed");
    } catch (err: any) {
      throw GeminiErrorNormalizer.normalize(err);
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
    const model = GeminiProviderAdapter.resolveGeminiModelId(request.modelId);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs || 35000);

    try {
      const parts = await this.buildGeminiParts(request.prompt, request.images, controller.signal);
      const body = this.buildRequestBody(request, model, parts);
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(secretApiKey)}`;

      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const errorBody = await response.text().catch(() => "");
        throw { status: response.status, statusText: response.statusText, body: errorBody };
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
