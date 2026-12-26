import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { FastifyInstance } from "fastify";
import { buildServer } from "../src/api/server.js";
import { GeminiProviderAdapter } from "../src/adapters/geminiAdapter.js";
import { GroqProviderAdapter } from "../src/adapters/groqAdapter.js";
import { OpenRouterProviderAdapter } from "../src/adapters/openrouterAdapter.js";
import { FastInferenceDispatcher } from "../src/engine/fastGateway/fastDispatcher.js";
import { CognitiveIntentAnalyzer } from "../src/engine/fastGateway/intentAnalyzer.js";

const TINY_JPEG_DATA_URI =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

describe("AI-Execution-Engine v2.0 — Multimodal Vision, System Prompt Fix & Model Routing", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("BugFix #1: GeminiProviderAdapter preserves systemInstruction and attaches inlineData for vision", async () => {
    const adapter = new GeminiProviderAdapter();
    const res = await adapter.execute(
      {
        requestId: "req-v2-1",
        taskId: "t-1",
        stepId: "s-1",
        attemptId: "a-1",
        resourceId: "r-1",
        modelId: "gemini-2.5-flash",
        prompt: "حلل مكونات هذا الطبق المصري بصيغة JSON",
        systemInstruction: "أنت خبير تغذية في KORVIA. المدرب هو القائد دائماً.",
        images: [{ mimeType: "image/jpeg", base64Data: "AAAA" }],
        parameters: {
          responseFormat: "json",
          thinkingBudget: 0,
        },
      },
      "simulated-test-key"
    );

    expect(res.finishReason).toBe("stop");
    expect(adapter.lastCapturedPayload).not.toBeNull();
    const payload = adapter.lastCapturedPayload as any;
    expect(payload.systemInstruction).toBeDefined();
    expect(payload.systemInstruction.parts[0].text).toContain("خبير تغذية في KORVIA");
    expect(payload.contents[0].parts[0].inlineData).toEqual({
      mimeType: "image/jpeg",
      data: "AAAA",
    });
    expect(payload.generationConfig.responseMimeType).toBe("application/json");
    expect(payload.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it("BugFix #2: GroqProviderAdapter keeps llama-3.3-70b-versatile intact and upgrades vision to llama-4-scout", async () => {
    const adapter = new GroqProviderAdapter();

    // Text request must NOT be hijacked to qwen/qwen3.8-27b
    await adapter.execute(
      {
        requestId: "req-groq-text",
        taskId: "t",
        stepId: "s",
        attemptId: "a",
        resourceId: "r",
        modelId: "llama-3.3-70b-versatile",
        prompt: "أعطني ملخص الالتزام الأسبوعي",
        systemInstruction: "KORVIA COACH SYSTEM",
      },
      "simulated-test-key"
    );
    expect((adapter.lastCapturedPayload as any).model).toBe("llama-3.3-70b-versatile");

    // Fictional qwen3.8-27b slug is sanitized to llama-3.3-70b-versatile
    expect(GroqProviderAdapter.resolveGroqModelId("qwen/qwen3.8-27b", false)).toBe("llama-3.3-70b-versatile");

    // Image request automatically selects Llama 4 Scout multimodal
    await adapter.execute(
      {
        requestId: "req-groq-vision",
        taskId: "t",
        stepId: "s",
        attemptId: "a",
        resourceId: "r",
        modelId: "llama-3.3-70b-versatile",
        prompt: "ما مكونات الوجبة؟",
        images: [{ mimeType: "image/jpeg", base64Data: "BBBB" }],
        parameters: { responseFormat: "json" },
      },
      "simulated-test-key"
    );
    const visionPayload = adapter.lastCapturedPayload as any;
    expect(visionPayload.model).toBe("meta-llama/llama-4-scout-17b-16e-instruct");
    expect(Array.isArray(visionPayload.messages[0].content)).toBe(true);
    expect(visionPayload.messages[0].content[1].type).toBe("image_url");
  });

  it("BugFix #3: OpenRouterProviderAdapter defaults to openrouter/free instead of tiny 2.6b model", () => {
    expect(OpenRouterProviderAdapter.resolveOpenRouterModel("", false)).toBe("openrouter/free");
    expect(OpenRouterProviderAdapter.resolveOpenRouterModel("liquid/lfm-2.5-2.6b:free", false)).toBe("openrouter/free");
    expect(OpenRouterProviderAdapter.resolveOpenRouterModel("meta-llama/llama-3.3-70b-instruct", true)).toBe(
      "openrouter/free"
    );
  });

  it("Multimodal Routing: CognitiveIntentAnalyzer and FastInferenceDispatcher route image_url messages to Vision Fleet", () => {
    const req = {
      model: "auto",
      messages: [
        { role: "system" as const, content: "KORVIA Meal Vision" },
        {
          role: "user" as const,
          content: [
            { type: "text" as const, text: "طبق فول وبيض مسلوق ونصف رغيف بلدي" },
            { type: "image_url" as const, image_url: { url: TINY_JPEG_DATA_URI } },
          ],
        },
      ],
    };

    const intent = CognitiveIntentAnalyzer.analyze(req);
    expect(intent.domain).toBe("VISION_MULTIMODAL");

    const chain = FastInferenceDispatcher.buildCandidateChain("auto", req);
    expect(chain[0]).toMatchObject({ provider: "gemini", model: "gemini-2.5-flash" });
    expect(chain[1]).toMatchObject({ provider: "groq", model: "meta-llama/llama-4-scout-17b-16e-instruct" });
    expect(chain.some((c) => c.provider === "openrouter" && c.model === "openrouter/free")).toBe(true);
    expect(chain.some((c) => c.provider === "cloudflare" && c.model.includes("llama-4-scout"))).toBe(true);
  });

  it("API Validation: POST /v1/chat/completions rejects > 3 images with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { "Content-Type": "application/json" },
      payload: {
        model: "vision_meal",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Too many images" },
              { type: "image_url", image_url: { url: TINY_JPEG_DATA_URI } },
              { type: "image_url", image_url: { url: TINY_JPEG_DATA_URI } },
              { type: "image_url", image_url: { url: TINY_JPEG_DATA_URI } },
              { type: "image_url", image_url: { url: TINY_JPEG_DATA_URI } },
            ],
          },
        ],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error.message).toContain("Maximum 3 images");
  });
});
