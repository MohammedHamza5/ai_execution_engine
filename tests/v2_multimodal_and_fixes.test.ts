import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { FastifyInstance } from "fastify";
import { buildServer } from "../src/api/server.js";
import { GeminiProviderAdapter } from "../src/adapters/geminiAdapter.js";
import { GroqProviderAdapter } from "../src/adapters/groqAdapter.js";
import { OpenRouterProviderAdapter } from "../src/adapters/openrouterAdapter.js";
import { FastInferenceDispatcher } from "../src/engine/fastGateway/fastDispatcher.js";
import { CognitiveIntentAnalyzer } from "../src/engine/fastGateway/intentAnalyzer.js";
import { oidcJwtVerifier } from "../src/api/auth/oidcJwtVerifier.js";
import { authPreHandler } from "../src/api/auth/authHook.js";

const TINY_JPEG_DATA_URI =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

function signEs256Jwt(
  privateKey: crypto.KeyObject,
  kid: string,
  claims: Record<string, unknown>
): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT", kid })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const sig = crypto.sign("sha256", signingInput, { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${headerB64}.${payloadB64}.${sig.toString("base64url")}`;
}

describe("AI-Execution-Engine v2.1 — Live 2026 Multimodal Fleet, System Prompt Fix & OIDC Auth", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("BugFix #1: GeminiProviderAdapter preserves systemInstruction, upgrades retired 2.5-flash to 3.5-flash-lite, and attaches inlineData", async () => {
    const adapter = new GeminiProviderAdapter();
    expect(GeminiProviderAdapter.resolveGeminiModelId("gemini-2.5-flash")).toBe("gemini-3.5-flash-lite");

    const res = await adapter.execute(
      {
        requestId: "req-v2-1",
        taskId: "t-1",
        stepId: "s-1",
        attemptId: "a-1",
        resourceId: "r-1",
        modelId: "gemini-3.8-flash",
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
  });

  it("BugFix #2: GroqProviderAdapter maps retired llama slugs to live qwen/qwen3.8-27b and supports multimodal vision", async () => {
    const adapter = new GroqProviderAdapter();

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
    expect((adapter.lastCapturedPayload as any).model).toBe("qwen/qwen3.8-27b");
    expect(GroqProviderAdapter.resolveGroqModelId("openai/gpt-oss-120b", false)).toBe("openai/gpt-oss-120b");

    await adapter.execute(
      {
        requestId: "req-groq-vision",
        taskId: "t",
        stepId: "s",
        attemptId: "a",
        resourceId: "r",
        modelId: "qwen/qwen3.8-27b",
        prompt: "ما مكونات الوجبة؟",
        images: [{ mimeType: "image/jpeg", base64Data: "BBBB" }],
        parameters: { responseFormat: "json" },
      },
      "simulated-test-key"
    );
    const visionPayload = adapter.lastCapturedPayload as any;
    expect(visionPayload.model).toBe("qwen/qwen3.8-27b");
    expect(Array.isArray(visionPayload.messages[0].content)).toBe(true);
    expect(visionPayload.messages[0].content[1].type).toBe("image_url");
  });

  it("BugFix #3: OpenRouterProviderAdapter defaults to openrouter/free and maps retired deepseek-r1:free", () => {
    expect(OpenRouterProviderAdapter.resolveOpenRouterModel("", false)).toBe("openrouter/free");
    expect(OpenRouterProviderAdapter.resolveOpenRouterModel("deepseek/deepseek-r1:free", false)).toBe("openrouter/free");
    expect(OpenRouterProviderAdapter.resolveOpenRouterModel("meta-llama/llama-3.3-70b-instruct", true)).toBe(
      "openrouter/free"
    );
  });

  it("Multimodal Routing: CognitiveIntentAnalyzer and FastInferenceDispatcher route image_url messages to Verified 2026 Vision Fleet", () => {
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
    expect(chain[0]).toMatchObject({ provider: "gemini", model: "gemini-helium" });
    expect(chain[1]).toMatchObject({ provider: "groq", model: "qwen/qwen3.8-27b" });
    expect(chain[2]).toMatchObject({ provider: "gemini", model: "gemini-3.5-flash-lite" });
    expect(chain.some((c) => c.provider === "cloudflare" && c.model.includes("llama-4-scout"))).toBe(true);
    expect(chain.some((c) => c.provider === "openrouter" && c.model === "openrouter/free")).toBe(true);
  });

  it("OIDC JWKS Security: accepts valid ES256 Supabase authenticated JWT and rejects anon, expired, or tampered JWTs", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const issuer = "https://vpsuqwnhlkmharmbcogy.supabase.co/auth/v1";
    const kid = "test-es256-kid";
    oidcJwtVerifier.registerPublicKeyForTesting(issuer, kid, publicKey);

    const nowSec = Math.floor(Date.now() / 1000);
    const validJwt = signEs256Jwt(privateKey, kid, {
      iss: issuer,
      sub: "user-uuid-123",
      role: "authenticated",
      exp: nowSec + 3600,
    });

    const anonJwt = signEs256Jwt(privateKey, kid, {
      iss: issuer,
      sub: "anon-uuid",
      role: "anon",
      exp: nowSec + 3600,
    });

    const expiredJwt = signEs256Jwt(privateKey, kid, {
      iss: issuer,
      sub: "user-uuid-123",
      role: "authenticated",
      exp: nowSec - 120,
    });

    expect((await oidcJwtVerifier.verifyJwt(validJwt))?.sub).toBe("user-uuid-123");
    expect(await oidcJwtVerifier.verifyJwt(anonJwt)).toBeNull();
    expect(await oidcJwtVerifier.verifyJwt(expiredJwt)).toBeNull();
    expect(await oidcJwtVerifier.verifyJwt(validJwt + "tampered")).toBeNull();

    const prevReq = process.env.REQUIRE_API_KEY;
    process.env.REQUIRE_API_KEY = "true";
    try {
      const req: any = {
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${validJwt}`,
          "x-tenant-id": "tenant-abc",
        },
      };
      let status = 200;
      const reply: any = {
        status(c: number) {
          status = c;
          return this;
        },
        send() {
          return this;
        },
      };
      await authPreHandler(req, reply);
      expect(status).toBe(200);
      expect(req.authContext?.keyId).toBe("oidc:user-uuid-123");
      expect(req.authContext?.tenantId).toBe("tenant-abc");
    } finally {
      if (prevReq === undefined) delete process.env.REQUIRE_API_KEY;
      else process.env.REQUIRE_API_KEY = prevReq;
    }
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
