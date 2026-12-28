import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { FastInferenceDispatcher } from "../src/engine/fastGateway/fastDispatcher.js";
import { keyPoolManager, classifyErrorForKeyPool } from "../src/engine/fastGateway/keyPoolManager.js";
import { shouldSkipVectorMemory } from "../src/engine/fastGateway/routingMatrix.js";
import { AllProvidersExhaustedError } from "../src/engine/fastGateway/types.js";
import { GeminiProviderAdapter } from "../src/adapters/geminiAdapter.js";
import { CloudflareProviderAdapter } from "../src/adapters/cloudflareAdapter.js";
import { parseRetryAfterMs } from "../src/adapters/retryHeaderUtils.js";
import { modelIntelligenceService } from "../src/engine/fastGateway/modelIntelligenceService.js";
import { embeddingsDispatcher } from "../src/engine/fastGateway/embeddingsDispatcher.js";
import { buildServer } from "../src/api/server.js";

describe("AI-Execution-Engine v3.0 — Granular Key Rotation, 6-Profile Matrix & Total Exhaustion Protocol", () => {
  beforeEach(() => {
    keyPoolManager.clearAllCooldowns();
    keyPoolManager.setKeysForTesting("groq", ["simulated-groq-1", "simulated-groq-2", "simulated-groq-3"]);
    keyPoolManager.setKeysForTesting("gemini", ["simulated-gem-1", "simulated-gem-2"]);
    keyPoolManager.setKeysForTesting("cloudflare", ["simulated-cf-1"], "acct-test");
    keyPoolManager.setKeysForTesting("openrouter", ["simulated-or-1"]);
    keyPoolManager.setKeysForTesting("apinex", ["simulated-apx-1"]);
    modelIntelligenceService.recordSuccess("groq", "qwen/qwen3.8-27b", 120);
    modelIntelligenceService.recordSuccess("groq", "allam-2-7b", 120);
    modelIntelligenceService.recordSuccess("groq", "openai/gpt-oss-120b", 120);
    modelIntelligenceService.recordSuccess("groq", "openai/gpt-oss-20b", 120);
    modelIntelligenceService.recordSuccess("gemini", "gemini-3.5-flash-lite", 150);
    modelIntelligenceService.recordSuccess("gemini", "gemini-3.1-flash-lite", 150);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    keyPoolManager.reloadFromEnv();
  });

  it("parseRetryAfterMs parses numeric seconds, Go durations, and HTTP dates", () => {
    expect(parseRetryAfterMs("12")).toBe(12_000);
    expect(parseRetryAfterMs("1m30s")).toBe(90_000);
    expect(parseRetryAfterMs("2.5s")).toBe(2_500);
    expect(parseRetryAfterMs("450ms")).toBe(1_000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });

  it("classifyErrorForKeyPool separates AUTH_DEAD, RPD_EXHAUSTED, RPM_COOLDOWN, and MODEL_NOT_FOUND", () => {
    expect(classifyErrorForKeyPool({ status: 401, message: "invalid_api_key" })?.reason).toBe("AUTH_DEAD");
    expect(classifyErrorForKeyPool({ status: 429, message: "Tokens per day (TPD) limit reached" })?.reason).toBe(
      "RPD_EXHAUSTED"
    );
    const rpm = classifyErrorForKeyPool({ status: 429, message: "rate limit RPM", retryAfterMs: 18_000 });
    expect(rpm?.reason).toBe("RPM_COOLDOWN");
    expect(rpm?.durationMs).toBe(18_000);
    expect(classifyErrorForKeyPool({ status: 404, message: "model not found" })?.isModelNotFound).toBe(true);
    expect(classifyErrorForKeyPool({ status: 500, message: "internal error" })).toBeNull();
  });

  it("RPD exhaustion on (key1, qwen) keeps (key1, gpt-oss-120b) healthy and active", () => {
    keyPoolManager.setKeysForTesting("groq", ["real-looking-groq-1"]);
    keyPoolManager.markModelCooldown("groq", "real-looking-groq-1", "qwen/qwen3.8-27b", "RPD_EXHAUSTED", 3_600_000);

    expect(keyPoolManager.getNextKeyForModel("groq", "qwen/qwen3.8-27b")).toBeNull();
    expect(keyPoolManager.getNextKeyForModel("groq", "openai/gpt-oss-120b")?.slot).toBe(1);
  });

  it("AUTH_DEAD isolates a revoked key globally while sibling keys continue serving", () => {
    keyPoolManager.markAuthDead("groq", "simulated-groq-1");
    expect(keyPoolManager.getHealthyKeyCountForModel("groq", "qwen/qwen3.8-27b")).toBe(2);

    const kA = keyPoolManager.getNextKeyForModel("groq", "qwen/qwen3.8-27b");
    const kB = keyPoolManager.getNextKeyForModel("groq", "qwen/qwen3.8-27b");
    expect(kA?.apiKey).not.toBe("simulated-groq-1");
    expect(kB?.apiKey).not.toBe("simulated-groq-1");

    const diag = keyPoolManager.getDetailedStats();
    expect(diag.providers.groq.authDeadKeys).toBe(1);
    expect(JSON.stringify(diag)).not.toContain("simulated-groq-1");
  });

  it("Thaghra #1 fix: 429 on Groq key #1 rotates to key #2 on the SAME model without poisoning the model", async () => {
    keyPoolManager.setKeysForTesting("groq", ["sk-live-key-1", "sk-live-key-2"]);
    const seenAuthHeaders: string[] = [];
    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes("api.groq.com/openai/v1/chat/completions")) {
        const auth = String(init?.headers?.Authorization || "");
        seenAuthHeaders.push(auth);
        if (seenAuthHeaders.length === 1) {
          return new Response(JSON.stringify({ error: { message: "rate_limit_exceeded RPM" } }), {
            status: 429,
            headers: { "retry-after": "20", "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "رد سليم من المفتاح الثاني" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("api.groq.com/openai/v1/models") || url.includes("openrouter.ai/api/v1/models")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return origFetch(input, init);
    });

    const res = await FastInferenceDispatcher.dispatch({
      model: "arabic_coaching",
      messages: [{ role: "user", content: "اختبار التدوير" }],
    });

    expect(seenAuthHeaders).toHaveLength(2);
    expect(seenAuthHeaders[0]).not.toBe(seenAuthHeaders[1]);
    expect(res.model).toBe("groq/qwen/qwen3.8-27b");
    expect(res.choices[0].message.content).toContain("المفتاح الثاني");
    expect(modelIntelligenceService.isModelHealthy("groq", "qwen/qwen3.8-27b")).toBe(true);
    expect(keyPoolManager.getHealthyKeyCountForModel("groq", "qwen/qwen3.8-27b")).toBe(1);
  });

  it("JSON Contract Guard: malformed JSON on primary model cascades cleanly to valid JSON on fallback", async () => {
    keyPoolManager.setKeysForTesting("groq", ["sk-groq-bad-json"]);
    keyPoolManager.setKeysForTesting("gemini", ["sk-gem-good-json"]);
    const seenHeaders: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes("api.groq.com/openai/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Sorry, not JSON at all!" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        expect(url).not.toContain("key=");
        const hdr = new Headers(init?.headers).get("x-goog-api-key") || "";
        seenHeaders.push(hdr);
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: JSON.stringify({ is_food: true, items: [{ dish_key: "eg_koshary" }] }) }] },
                finishReason: "STOP",
              },
            ],
            usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 20 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("unexpected", { status: 500 });
    });

    const res = await FastInferenceDispatcher.dispatch({
      model: "vision_meal",
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "حلل الكشري" },
            {
              type: "image_url",
              image_url: {
                url: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
              },
            },
          ],
        },
      ],
    });

    expect(res.billing?.provider).toBe("gemini");
    expect(JSON.parse(res.choices[0].message.content).is_food).toBe(true);
    expect(seenHeaders[0]).toBe("sk-gem-good-json");
  });

  it("Total exhaustion returns AllProvidersExhaustedError with Retry-After and HTTP 429 on route", async () => {
    keyPoolManager.setKeysForTesting("groq", ["sk-g1"]);
    keyPoolManager.setKeysForTesting("gemini", ["sk-m1"]);
    keyPoolManager.setKeysForTesting("cloudflare", ["sk-c1"], "acct-1");
    keyPoolManager.setKeysForTesting("openrouter", ["sk-o1"]);
    keyPoolManager.setKeysForTesting("apinex", ["sk-a1"]);

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(JSON.stringify({ error: { message: "rate_limit_exceeded RPM" } }), {
        status: 429,
        headers: { "retry-after": "33", "Content-Type": "application/json" },
      });
    });

    const app = buildServer();
    await app.ready();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        payload: {
          model: "micro_classification",
          skip_memory: true,
          messages: [{ role: "user", content: "تصنيف سريع" }],
        },
      });
      expect(res.statusCode).toBe(429);
      const body = JSON.parse(res.body);
      expect(body.error.code).toBe("ALL_PROVIDERS_EXHAUSTED");
      expect(body.error.retry_after_seconds).toBeGreaterThanOrEqual(5);
      expect(res.headers["retry-after"]).toBeDefined();
    } finally {
      await app.close();
    }
  });

  it("6-Profile Routing Matrix honors explicit vision pick, deep_diagnosis, fast_gym_floor, long_context, and apinex", () => {
    const visionExplicit = FastInferenceDispatcher.buildCandidateChain("gemini-3.5-flash-lite", {
      model: "gemini-3.5-flash-lite",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "صورة وجبة" },
            {
              type: "image_url",
              image_url: {
                url: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
              },
            },
          ],
        },
      ],
    });
    expect(visionExplicit[0]).toMatchObject({ provider: "gemini", model: "gemini-3.5-flash-lite" });
    expect(visionExplicit.some((c) => c.model === "google/gemma-4-31b-it:free")).toBe(true);
    expect(visionExplicit.some((c) => c.model === "nvidia/nemotron-3.5-super-vl:free")).toBe(true);

    const deep = FastInferenceDispatcher.buildCandidateChain("deep_diagnosis");
    expect(deep[0]).toMatchObject({ provider: "groq", model: "openai/gpt-oss-120b" });
    expect(deep.some((c) => c.model === "nvidia/nemotron-3-ultra-550b-a55b:free")).toBe(true);

    const fastFloor = FastInferenceDispatcher.buildCandidateChain("fast_gym_floor");
    expect(fastFloor[0]).toMatchObject({ provider: "groq", model: "openai/gpt-oss-20b" });
    expect(fastFloor.some((c) => c.provider === "apinex")).toBe(true);

    const longCtx = FastInferenceDispatcher.buildCandidateChain("long_context");
    expect(longCtx[0]).toMatchObject({ provider: "gemini", model: "gemini-3.5-flash-lite" });
    expect(longCtx.some((c) => c.model === "z-ai/glm-5.3:free")).toBe(true);

    const coaching = FastInferenceDispatcher.buildCandidateChain("arabic_coaching");
    expect(coaching[0]).toMatchObject({ provider: "groq", model: "qwen/qwen3.8-27b" });
    expect(coaching[1]).toMatchObject({ provider: "groq", model: "allam-2-7b" });
    expect(coaching.some((c) => c.provider === "apinex")).toBe(true);
  });

  it("shouldSkipVectorMemory bypasses Cloudflare embeddings for vision, micro_classification, and explicit skip_memory", async () => {
    expect(shouldSkipVectorMemory({ model: "vision_meal", messages: [{ role: "user", content: "hi" }] })).toBe(true);
    expect(shouldSkipVectorMemory({ model: "micro_classification", messages: [{ role: "user", content: "hi" }] })).toBe(
      true
    );
    expect(shouldSkipVectorMemory({ model: "arabic_coaching", skip_memory: true, messages: [{ role: "user", content: "hi" }] })).toBe(
      true
    );
    expect(shouldSkipVectorMemory({ model: "arabic_coaching", messages: [{ role: "user", content: "hi" }] })).toBe(
      false
    );

    const embSpy = vi.spyOn(embeddingsDispatcher, "getEmbeddings");
    const app = buildServer();
    await app.ready();
    try {
      await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        payload: {
          model: "fast_gym_floor",
          tenantId: "korvia-tenant-skip",
          namespace: "swap",
          skip_memory: true,
          messages: [{ role: "user", content: "بديل للبنش" }],
        },
      });
      expect(embSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("CloudflareProviderAdapter.executeStream yields SSE deltas and GeminiProviderAdapter uses x-goog-api-key header", async () => {
    const cfAdapter = new CloudflareProviderAdapter();
    const cfChunks: string[] = [];
    const cfStreamRes = await cfAdapter.executeStream(
      {
        requestId: "r-cf",
        taskId: "t",
        stepId: "s",
        attemptId: "a",
        resourceId: "res",
        modelId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        prompt: "مرحباً",
      },
      "simulated-cf",
      (d) => cfChunks.push(d)
    );
    expect(cfStreamRes.finishReason).toBe("stop");
    expect(cfChunks.length).toBeGreaterThan(0);

    const gemAdapter = new GeminiProviderAdapter();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: any) => {
      const url = String(input);
      expect(url).not.toContain("?key=");
      expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("secret-hdr-key");
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    const gemRes = await gemAdapter.execute(
      {
        requestId: "r-gem",
        taskId: "t",
        stepId: "s",
        attemptId: "a",
        resourceId: "res",
        modelId: "gemini-3.5-flash-lite",
        prompt: "ping",
      },
      "secret-hdr-key"
    );
    expect(gemRes.outputText).toBe("OK");
  });
});
