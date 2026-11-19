import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { applyPlatformNetworkPolicy } from "../src/config/networkPolicy.js";
import { buildServer } from "../src/api/server.js";
import { FastifyInstance } from "fastify";
import {
  modelIntelligenceService,
  MODEL_GENERATION_CATALOG,
} from "../src/engine/fastGateway/modelIntelligenceService.js";

describe("Model Intelligence Dual-Engine Tests (Check 1: Liveness + Check 2: Currency)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    applyPlatformNetworkPolicy();
    app = buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  describe("Check 1: Model Liveness Watcher & Operability Guard", () => {
    it("should start with operational status for registered catalog models", () => {
      const card = modelIntelligenceService.getLivenessCard("groq", "llama-3.3-70b-versatile");
      expect(card).toBeDefined();
      expect(card.status).toBe("OPERATIONAL");
      expect(card.is_alive).toBe(true);
      expect(modelIntelligenceService.isModelHealthy("groq", "llama-3.3-70b-versatile")).toBe(true);
    });

    it("should transition to OUT_OF_SERVICE upon permanent error (404 / deprecated)", () => {
      modelIntelligenceService.recordFailure("groq", "deprecated-model-xyz", {
        message: "Model deprecated-model-xyz does not exist or has been decommissioned (404)",
      });

      const card = modelIntelligenceService.getLivenessCard("groq", "deprecated-model-xyz");
      expect(card.status).toBe("OUT_OF_SERVICE");
      expect(card.is_alive).toBe(false);
      expect(card.lastFailureReason).toContain("does not exist");
      // Must be immediately rejected by the healthy check
      expect(modelIntelligenceService.isModelHealthy("groq", "deprecated-model-xyz")).toBe(false);
    });

    it("should transition to COOLDOWN on rate limit (429)", () => {
      modelIntelligenceService.recordFailure("groq", "llama-3.1-8b-instant", {
        status: 429,
        message: "Rate limit reached: tokens per minute exceeded",
      });

      const card = modelIntelligenceService.getLivenessCard("groq", "llama-3.1-8b-instant");
      expect(card.status).toBe("COOLDOWN");
      expect(card.cooldownUntil).toBeGreaterThan(Date.now());
      expect(modelIntelligenceService.isModelHealthy("groq", "llama-3.1-8b-instant")).toBe(false);
    });

    it("should recover to OPERATIONAL upon successful execution", () => {
      modelIntelligenceService.recordSuccess("groq", "llama-3.1-8b-instant", 145);

      const card = modelIntelligenceService.getLivenessCard("groq", "llama-3.1-8b-instant");
      expect(card.status).toBe("OPERATIONAL");
      expect(card.is_alive).toBe(true);
      expect(card.consecutiveFailures).toBe(0);
      expect(card.latencyP95Ms).toBeDefined();
      expect(modelIntelligenceService.isModelHealthy("groq", "llama-3.1-8b-instant")).toBe(true);
    });
  });

  describe("Check 2: Model Currency & Superiority Benchmark", () => {
    it("should recognize flagship models as latest generation with no superior alternative", () => {
      const groqFlagship = modelIntelligenceService.analyzeCurrency("llama-3.3-70b-versatile", "groq");
      expect(groqFlagship.is_latest_generation).toBe(true);
      expect(groqFlagship.has_superior_alternative).toBe(false);
      expect(groqFlagship.tier).toBe("TIER_1_FLAGSHIP");

      const geminiFlagship = modelIntelligenceService.analyzeCurrency("gemini-flash-latest", "gemini");
      expect(geminiFlagship.is_latest_generation).toBe(true);
      expect(geminiFlagship.has_superior_alternative).toBe(false);
    });

    it("should detect superior alternative for older/smaller models", () => {
      const llama8b = modelIntelligenceService.analyzeCurrency("llama-3.1-8b-instant", "groq");
      expect(llama8b.is_latest_generation).toBe(false);
      expect(llama8b.has_superior_alternative).toBe(true);
      expect(llama8b.superior_model).toBe("llama-3.3-70b-versatile");
      expect(llama8b.upgrade_rationale_ar).toContain("أحدث وأقوى");

      const legacyLlama3 = modelIntelligenceService.analyzeCurrency("llama-3-70b-8192", "groq");
      expect(legacyLlama3.has_superior_alternative).toBe(true);
      expect(legacyLlama3.superior_model).toBe("llama-3.3-70b-versatile");

      const gemini15 = modelIntelligenceService.analyzeCurrency("gemini-1.5-flash", "gemini");
      expect(gemini15.has_superior_alternative).toBe(true);
      expect(gemini15.superior_model).toBe("gemini-flash-latest");
    });

    it("should auto-upgrade candidates to superior flagship", () => {
      const candidate8b = {
        provider: "groq" as const,
        model: "llama-3.1-8b-instant",
        apiKey: "test-key",
      };
      const upgraded = modelIntelligenceService.resolveAutoUpgrade(candidate8b);
      expect(upgraded.autoUpgraded).toBe(true);
      expect(upgraded.candidate.model).toBe("llama-3.3-70b-versatile");

      // Invalid slug sanitation
      const invalidCandidate = {
        provider: "groq" as const,
        model: "qwen/qwen3.8-27b",
        apiKey: "test-key",
      };
      const fixed = modelIntelligenceService.resolveAutoUpgrade(invalidCandidate);
      expect(fixed.autoUpgraded).toBe(true);
      expect(fixed.candidate.model).toBe("llama-3.3-70b-versatile");
    });

    it("builds comprehensive telemetry report matching both checks", () => {
      const report = modelIntelligenceService.buildIntelligenceReport({
        modelRequested: "llama-3.1-8b",
        candidate: { provider: "groq", model: "llama-3.3-70b-versatile", apiKey: "" },
        latencyMs: 180,
        autoUpgraded: true,
        upgradeNoteAr: "ترقية تلقائية",
      });

      expect(report.liveness.is_alive).toBe(true);
      expect(report.liveness.status).toBe("OPERATIONAL");
      expect(report.liveness.latency_ms).toBe(180);
      expect(report.currency.model_requested).toBe("llama-3.1-8b");
      expect(report.currency.model_dispatched).toBe("llama-3.3-70b-versatile");
      expect(report.currency.auto_upgraded).toBe(true);
      expect(report.currency.is_latest_generation).toBe(true);
    });
  });

  describe("API Endpoints for Health & Catalog", () => {
    it("GET /v1/models/health returns fleet operability status", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/v1/models/health",
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.status).toBeDefined();
      expect(body.summary).toBeDefined();
      expect(body.summary.total_models).toBeGreaterThan(0);
      expect(Array.isArray(body.models)).toBe(true);
    });

    it("GET /v1/models/catalog returns full generation taxonomy", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/v1/models/catalog",
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.version).toBe("2026.1");
      expect(Array.isArray(body.catalog)).toBe(true);
      expect(body.catalog.length).toBe(MODEL_GENERATION_CATALOG.length);
    });

    it("GET /v1/models/recommendations returns currency and upgrade recommendation", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/v1/models/recommendations?model=llama-3.1-8b-instant&provider=groq",
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.analysis).toBeDefined();
      expect(body.analysis.has_superior_alternative).toBe(true);
      expect(body.analysis.superior_model).toBe("llama-3.3-70b-versatile");
    });

    it("GET /v1/models returns models enriched with health and currency", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/v1/models",
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      const groq70b = body.data.find((m: any) => m.id === "llama-3.3-70b");
      expect(groq70b).toBeDefined();
      expect(groq70b.health).toBeDefined();
      expect(groq70b.health.status).toBeDefined();
      expect(groq70b.currency).toBeDefined();
      expect(groq70b.currency.is_latest_generation).toBe(true);
    });
  });
});
