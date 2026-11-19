import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import {
  modelIntelligenceService,
  MODEL_GENERATION_CATALOG,
} from "../../engine/fastGateway/modelIntelligenceService.js";
import { FastInferenceDispatcher } from "../../engine/fastGateway/fastDispatcher.js";

const probeSchema = z.object({
  provider: z.string().optional(),
  model: z.string().optional(),
});

export async function modelsHealthRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * GET /v1/models/health
   * Returns real-time health and liveness cards for all fleet models.
   * Answers Check 1: "هل الموديل يعمل ويستقبل ويرد أم خارج الخدمة؟"
   */
  fastify.get("/v1/models/health", async (_request: FastifyRequest, reply: FastifyReply) => {
    const cards = modelIntelligenceService.getAllLivenessCards();
    const operationalCount = cards.filter((c) => c.status === "OPERATIONAL").length;
    const degradedCount = cards.filter((c) => c.status === "DEGRADED").length;
    const outOfServiceCount = cards.filter((c) => c.status === "OUT_OF_SERVICE").length;
    const cooldownCount = cards.filter((c) => c.status === "COOLDOWN").length;

    return reply.status(200).send({
      status: outOfServiceCount === 0 ? "healthy" : "partially_degraded",
      summary: {
        total_models: cards.length,
        operational: operationalCount,
        degraded: degradedCount,
        cooldown: cooldownCount,
        out_of_service: outOfServiceCount,
      },
      models: cards,
    });
  });

  /**
   * POST /v1/models/probe
   * Triggers an active live ping probe on a specified model or all models
   * to verify that it actually receives input and responds.
   */
  fastify.post("/v1/models/probe", async (request: FastifyRequest, reply: FastifyReply) => {
    const parse = probeSchema.safeParse(request.body || {});
    if (!parse.success) {
      return reply.status(400).send({
        error: {
          message: "Invalid probe payload",
          details: parse.error.format(),
        },
      });
    }

    const { provider, model } = parse.data;

    if (provider && model) {
      const card = await FastInferenceDispatcher.probeModel(provider, model);
      return reply.status(200).send({
        model: `${provider}/${model}`,
        card,
      });
    }

    // Probe all active catalog models concurrently
    const probeTargets = MODEL_GENERATION_CATALOG.filter((m) => m.is_latest_generation);
    const results = await Promise.allSettled(
      probeTargets.map((target) => FastInferenceDispatcher.probeModel(target.provider, target.model))
    );

    const probedCards = results.map((r, i) => {
      if (r.status === "fulfilled") return r.value;
      const target = probeTargets[i];
      return modelIntelligenceService.getLivenessCard(target.provider, target.model);
    });

    return reply.status(200).send({
      message: `Probed ${probeTargets.length} frontier models`,
      models: probedCards,
    });
  });

  /**
   * GET /v1/models/catalog
   * Returns the complete generation taxonomy and capability hierarchy.
   * Answers Check 2: "هل هناك أحدث وأقوى منه متوفر أم لا؟"
   */
  fastify.get("/v1/models/catalog", async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.status(200).send({
      version: "2026.1",
      catalog: MODEL_GENERATION_CATALOG,
    });
  });

  /**
   * GET /v1/models/recommendations
   * Analyzes an arbitrary model string to check if there is a newer and stronger alternative.
   */
  fastify.get(
    "/v1/models/recommendations",
    async (request: FastifyRequest<{ Querystring: { model?: string; provider?: string } }>, reply: FastifyReply) => {
      const model = request.query.model || "auto";
      const provider = request.query.provider;
      const analysis = modelIntelligenceService.analyzeCurrency(model, provider);

      return reply.status(200).send({
        query: { model, provider },
        analysis,
      });
    }
  );
}
