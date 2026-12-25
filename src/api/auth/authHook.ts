import { timingSafeEqual } from "node:crypto";
import { FastifyRequest, FastifyReply } from "fastify";
import { apiKeyService, AuthContext } from "./apiKeyService.js";

declare module "fastify" {
  interface FastifyRequest {
    authContext?: AuthContext;
  }
}

const PUBLIC_PREFIXES = ["/health", "/readiness", "/dashboard", "/favicon.ico", "/v1/models", "/v1/fleet/stats"];

function safeKeyEquals(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

export async function authPreHandler(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const url = request.url.split("?")[0];

  // Bypass public observability and health routes
  if (PUBLIC_PREFIXES.some((p) => url.startsWith(p)) || url === "/") {
    return;
  }

  // Extract key from X-API-Key or Authorization: Bearer
  let rawKey: string | undefined;
  const xApiKey = request.headers["x-api-key"];
  if (typeof xApiKey === "string") {
    rawKey = xApiKey.trim();
  } else {
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      rawKey = authHeader.substring(7).trim();
    }
  }

  // If key is provided, validate strictly (constant-time master key compare + DB API key check)
  if (rawKey) {
    const masterKey = (process.env.MASTER_API_KEY || process.env.ENGINE_API_KEY || "").trim();
    if (masterKey && safeKeyEquals(rawKey, masterKey)) {
      request.authContext = {
        keyId: "master-key",
        tenantId: "00000000-0000-0000-0000-000000000001",
        scopes: ["*"],
      };
      return;
    }

    const context = await apiKeyService.authenticateApiKey(rawKey);
    if (!context) {
      reply.status(401).send({
        error: "UNAUTHORIZED",
        message: "Invalid, revoked, or expired API key",
      });
      return;
    }
    request.authContext = context;
    return;
  }

  // Enforce mandatory key in production or whenever REQUIRE_API_KEY=true
  if (process.env.REQUIRE_API_KEY === "true" || process.env.NODE_ENV === "production") {
    reply.status(401).send({
      error: "MISSING_API_KEY",
      message: "Authentication required. Provide an API key via X-API-Key or Authorization header",
    });
    return;
  }
}
