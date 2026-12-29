import { timingSafeEqual } from "node:crypto";
import { FastifyRequest, FastifyReply } from "fastify";
import { apiKeyService, AuthContext } from "./apiKeyService.js";
import { oidcJwtVerifier } from "./oidcJwtVerifier.js";

declare module "fastify" {
  interface FastifyRequest {
    authContext?: AuthContext;
  }
}

const PUBLIC_PREFIXES = ["/health", "/readiness", "/dashboard", "/favicon.ico", "/v1/models"];
const DEV_ONLY_PUBLIC_PREFIXES = ["/v1/fleet/stats"];

function isAuthRequired(): boolean {
  return process.env.REQUIRE_API_KEY === "true" || process.env.NODE_ENV === "production";
}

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

  // Bypass public observability and health routes (keep /v1/fleet/stats auth-protected in production)
  if (
    PUBLIC_PREFIXES.some((p) => url.startsWith(p)) ||
    url === "/" ||
    (!isAuthRequired() && DEV_ONLY_PUBLIC_PREFIXES.some((p) => url.startsWith(p)))
  ) {
    return;
  }

  // Extract key or OIDC JWT from X-API-Key or Authorization: Bearer
  let rawKey: string | undefined;
  const xApiKey = request.headers["x-api-key"];
  if (typeof xApiKey === "string" && xApiKey.trim().length > 0) {
    rawKey = xApiKey.trim();
  } else {
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      rawKey = authHeader.substring(7).trim();
    }
  }

  if (rawKey) {
    // 1. Constant-time master key verification
    const masterKey = (process.env.MASTER_API_KEY || process.env.ENGINE_API_KEY || "").trim();
    if (masterKey && safeKeyEquals(rawKey, masterKey)) {
      request.authContext = {
        keyId: "master-key",
        tenantId: "00000000-0000-0000-0000-000000000001",
        scopes: ["*"],
      };
      return;
    }

    // 2. Cryptographic OIDC / Supabase Auth ES256 JWT verification (for trusted gateway callers)
    if (rawKey.startsWith("eyJ") && rawKey.split(".").length === 3) {
      const claims = await oidcJwtVerifier.verifyJwt(rawKey);
      if (claims) {
        const headerTenant =
          typeof request.headers["x-tenant-id"] === "string" && request.headers["x-tenant-id"].trim()
            ? request.headers["x-tenant-id"].trim()
            : claims.sub;
        request.authContext = {
          keyId: `oidc:${claims.sub}`,
          tenantId: headerTenant,
          scopes: ["*"],
        };
        return;
      }
    }

    // 3. Database-backed aix_* API key verification
    const context = await apiKeyService.authenticateApiKey(rawKey);
    if (!context) {
      reply.status(401).send({
        error: "UNAUTHORIZED",
        message: "Invalid, revoked, or expired API key or OIDC token",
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
      message: "Authentication required. Provide an API key or verified OIDC Bearer token",
    });
    return;
  }
}
