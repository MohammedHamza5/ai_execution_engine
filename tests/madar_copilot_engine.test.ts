import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { buildServer } from "../src/api/server.js";
import { FastifyInstance } from "fastify";
import { vectorMemory } from "../src/memory/vectorMemory.js";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("MADAR | ABOP Multi-Tenant Copilot, Multimodal Intake & Roleplay Engine", () => {
  let app: FastifyInstance;
  const tenantA = "11111111-1111-4111-8111-111111111101";
  const tenantB = "22222222-2222-4222-8222-222222222202";

  beforeAll(async () => {
    app = buildServer();
    await app.ready();
  });

  beforeEach(() => {
    vectorMemory.clearTenant(tenantA);
    vectorMemory.clearTenant(tenantB);
  });

  afterAll(async () => {
    await app.close();
  });

  it("removes legacy COACH PERSONA frame from chatCompletions.ts", () => {
    const src = readFileSync(
      path.resolve("src/api/routes/chatCompletions.ts"),
      "utf-8"
    );
    expect(src).not.toContain("COACH PERSONA");
    expect(src).toContain("MADAR | ABOP MULTI-TENANT BUSINESS CONTEXT");
  });

  it("enforces strict tenant isolation in /v1/memory/* and rejects cross-tenant access", async () => {
    const storeA = await app.inject({
      method: "POST",
      url: "/v1/memory/store",
      headers: { "x-tenant-id": tenantA },
      payload: {
        tenantId: tenantA,
        content: "سعر باقة العيادات الذهبية 4500 ريال شهرياً في الرياض",
      },
    });
    expect(storeA.statusCode).toBe(201);
    const storeBodyA = JSON.parse(storeA.body);
    expect(storeBodyA.record.namespace).toBe(`tenant:${tenantA}:business_knowledge`);

    // Tenant B searches its own namespace -> MUST NOT see Tenant A's pricing
    const searchB = await app.inject({
      method: "POST",
      url: "/v1/memory/search",
      headers: { "x-tenant-id": tenantB },
      payload: {
        tenantId: tenantB,
        query: "باقة العيادات 4500",
      },
    });
    expect(searchB.statusCode).toBe(200);
    expect(JSON.parse(searchB.body).matches).toHaveLength(0);

    // Tenant B attempts to pass Tenant A's scoped namespace -> 403 Forbidden
    const crossTenant = await app.inject({
      method: "POST",
      url: "/v1/memory/search",
      headers: { "x-tenant-id": tenantB },
      payload: {
        tenantId: tenantB,
        namespace: `tenant:${tenantA}:business_knowledge`,
        query: "باقة العيادات",
      },
    });
    expect(crossTenant.statusCode).toBe(403);
    expect(JSON.parse(crossTenant.body).error).toBe("CROSS_TENANT_NAMESPACE_FORBIDDEN");
  });

  it("processes multimodal intake (CSV + policy + URL) returning facts & structured toolCalls", async () => {
    const intakeRes = await app.inject({
      method: "POST",
      url: "/v1/multimodal/intake",
      headers: { "x-tenant-id": tenantA },
      payload: {
        tenantId: tenantA,
        inputType: "csv",
        fileName: "clinics_pricing.csv",
        useDeterministicFallbackOnly: true,
        content: [
          "المنتج,السعر,رقم_الفرع",
          "باقة النخبة بسعر 4500 ريال شهرياً",
          "ضمان استرجاع كامل خلال 14 يوماً",
          "أوقف الرد التلقائي واجعل واتساب على وضع المسودة observe_draft_only",
        ].join("\n"),
      },
    });

    expect(intakeRes.statusCode).toBe(200);
    const body = JSON.parse(intakeRes.body);
    expect(body.success).toBe(true);
    expect(body.facts.length).toBeGreaterThanOrEqual(2);
    expect(body.facts[0].evidenceSnippet).toBeDefined();
    expect(body.facts[0].confidence).toBeGreaterThan(0.5);

    const toolNames = body.toolCalls.map((t: any) => t.name);
    expect(toolNames).toContain("schema_upsert_field");
    expect(toolNames).toContain("policy_update_channel");
    expect(toolNames).toContain("knowledge_upsert_claim");
    expect(body.billing).toBeDefined();
  });

  it("rejects empty unprocessable media intake with explicit 422 error instead of fake facts", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/multimodal/intake",
      payload: {
        tenantId: tenantA,
        inputType: "video",
      },
    });

    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error).toBe("UNPROCESSABLE_MEDIA_INPUT");
  });

  it("runs customer roleplay turn, learns owner feedback, persists rule, and regenerates improved reply", async () => {
    const turn1 = await app.inject({
      method: "POST",
      url: "/v1/roleplay/turn",
      payload: {
        tenantId: tenantA,
        channel: "whatsapp",
        customerPersona: "price_hesitant",
        customerMessage: "بكم الاشتراك وهل في ضمان؟",
        useDeterministicFallbackOnly: true,
        groundedFacts: [
          { predicate: "price", typedValue: "الباقة الشهرية بسعر 3900 ريال" },
          { predicate: "refund_policy", typedValue: "ضمان استرجاع خلال 14 يوماً" },
        ],
      },
    });

    expect(turn1.statusCode).toBe(200);
    const turn1Body = JSON.parse(turn1.body);
    expect(turn1Body.employeeReply).toContain("3900");
    expect(turn1Body.citedFacts.length).toBeGreaterThanOrEqual(1);

    // Owner submits live correction feedback in the same chat
    const feedbackRes = await app.inject({
      method: "POST",
      url: "/v1/roleplay/feedback",
      payload: {
        tenantId: tenantA,
        sessionId: turn1Body.sessionId,
        channel: "whatsapp",
        customerPersona: "price_hesitant",
        customerMessage: "بكم الاشتراك وهل في ضمان؟",
        previousReply: turn1Body.employeeReply,
        correctionFeedback: "اذكر دائماً أن التفعيل مجاني خلال 48 ساعة عند الاشتراك السنوي",
        useDeterministicFallbackOnly: true,
        groundedFacts: [
          { predicate: "price", typedValue: "الباقة الشهرية بسعر 3900 ريال" },
        ],
      },
    });

    expect(feedbackRes.statusCode).toBe(200);
    const fbBody = JSON.parse(feedbackRes.body);
    expect(fbBody.toolCall.name).toBe("roleplay_learn_rule");
    expect(fbBody.learnedRule).toContain("التفعيل مجاني خلال 48 ساعة");
    expect(fbBody.regeneratedTurn.employeeReply).toContain("التفعيل مجاني خلال 48 ساعة");
    expect(fbBody.regeneratedTurn.appliedRules.length).toBeGreaterThanOrEqual(1);

    // Verify rollback via /v1/memory/delete removes the learned rule cleanly
    const delRes = await app.inject({
      method: "POST",
      url: "/v1/memory/delete",
      payload: {
        tenantId: tenantA,
        namespace: "roleplay_rules",
        recordId: fbBody.memoryRecordId,
      },
    });
    expect(delRes.statusCode).toBe(200);
    expect(JSON.parse(delRes.body).deleted).toBe(true);
  });
});
