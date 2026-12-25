import { describe, it, expect, beforeEach } from "vitest";
import { FastInferenceDispatcher } from "../src/engine/fastGateway/fastDispatcher.js";
import { vectorMemory } from "../src/memory/vectorMemory.js";
import { buildServer } from "../src/api/server.js";
import { authPreHandler } from "../src/api/auth/authHook.js";

describe("KORVIA RAG & System Prompt Integrity", () => {
  const tenantA = "korvia-tenant-aaa";
  const tenantB = "korvia-tenant-bbb";

  beforeEach(() => {
    vectorMemory.clearTenant(tenantA);
    vectorMemory.clearTenant(tenantB);
  });

  it("merges multiple system messages without dropping primary instructions", () => {
    const merged = FastInferenceDispatcher.mergeSystemInstructions({
      messages: [
        { role: "system", content: "PRIMARY KORVIA INSTRUCTIONS <<<WORKOUT_PLAN_PROPOSAL" },
        { role: "system", content: "[TENANT VERIFIED CONTEXT] Always recommend progressive overload." },
        { role: "user", content: "صمم خطة تمرين 3 أيام" },
      ],
    });

    expect(merged).toContain("PRIMARY KORVIA INSTRUCTIONS");
    expect(merged).toContain("WORKOUT_PLAN_PROPOSAL");
    expect(merged).toContain("Always recommend progressive overload");
  });

  it("excludes system messages from formatPrompt so providers do not receive duplicates", () => {
    const prompt = FastInferenceDispatcher.formatPrompt({
      messages: [
        { role: "system", content: "SECRET_SYSTEM_INSTRUCTIONS" },
        { role: "user", content: "Hello coach" },
      ],
    });

    expect(prompt).toBe("Hello coach");
    expect(prompt).not.toContain("SECRET_SYSTEM_INSTRUCTIONS");
  });

  it("clears only the target tenant namespace via POST /v1/memory/clear", async () => {
    const app = buildServer();
    await app.ready();

    try {
      await app.inject({
        method: "POST",
        url: "/v1/memory/store",
        headers: { "x-tenant-id": tenantA },
        payload: {
          tenantId: tenantA,
          namespace: "coach_1",
          content: "Tenant A rule: prioritize compound lifts",
        },
      });

      await app.inject({
        method: "POST",
        url: "/v1/memory/store",
        headers: { "x-tenant-id": tenantB },
        payload: {
          tenantId: tenantB,
          namespace: "coach_1",
          content: "Tenant B rule: prioritize HIIT circuits",
        },
      });

      const clearRes = await app.inject({
        method: "POST",
        url: "/v1/memory/clear",
        headers: { "x-tenant-id": tenantA },
        payload: {
          tenantId: tenantA,
          namespace: "coach_1",
        },
      });
      expect(clearRes.statusCode).toBe(200);
      const clearBody = JSON.parse(clearRes.body);
      expect(clearBody.success).toBe(true);
      expect(clearBody.clearedCount).toBe(1);

      const listA = await app.inject({
        method: "POST",
        url: "/v1/memory/list",
        headers: { "x-tenant-id": tenantA },
        payload: { tenantId: tenantA, namespace: "coach_1" },
      });
      expect(JSON.parse(listA.body).records).toHaveLength(0);

      const listB = await app.inject({
        method: "POST",
        url: "/v1/memory/list",
        headers: { "x-tenant-id": tenantB },
        payload: { tenantId: tenantB, namespace: "coach_1" },
      });
      expect(JSON.parse(listB.body).records).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it("authPreHandler enforces MASTER_API_KEY and rejects missing key in production/REQUIRE_API_KEY", async () => {
    const prevMaster = process.env.MASTER_API_KEY;
    const prevReq = process.env.REQUIRE_API_KEY;
    process.env.MASTER_API_KEY = "unit-test-master-secret-key-xyz";
    process.env.REQUIRE_API_KEY = "true";

    const makeReply = () => {
      let statusCode = 200;
      let payload: any = null;
      return {
        get statusCode() {
          return statusCode;
        },
        get payload() {
          return payload;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        send(body: any) {
          payload = body;
          return this;
        },
      };
    };

    try {
      // Missing key -> 401
      const missingReply = makeReply();
      await authPreHandler({ url: "/v1/chat/completions", headers: {} } as any, missingReply as any);
      expect(missingReply.statusCode).toBe(401);
      expect(missingReply.payload?.error).toBe("MISSING_API_KEY");

      // Valid MASTER_API_KEY -> allowed with wildcard master-key context
      const validReq: any = {
        url: "/v1/chat/completions",
        headers: { authorization: "Bearer unit-test-master-secret-key-xyz" },
      };
      const validReply = makeReply();
      await authPreHandler(validReq, validReply as any);
      expect(validReply.statusCode).toBe(200);
      expect(validReq.authContext?.keyId).toBe("master-key");
      expect(validReq.authContext?.scopes).toContain("*");

      // Public /health stays accessible without key
      const healthReply = makeReply();
      await authPreHandler({ url: "/health", headers: {} } as any, healthReply as any);
      expect(healthReply.statusCode).toBe(200);
    } finally {
      if (prevMaster === undefined) delete process.env.MASTER_API_KEY;
      else process.env.MASTER_API_KEY = prevMaster;
      if (prevReq === undefined) delete process.env.REQUIRE_API_KEY;
      else process.env.REQUIRE_API_KEY = prevReq;
    }
  });
});
