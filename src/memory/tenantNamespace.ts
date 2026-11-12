import { FastifyRequest } from "fastify";

export class TenantIsolationError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(code: string, message: string, statusCode = 403) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface TenantNamespaceResolution {
  tenantId?: string;
  namespace: string;
  isTenantScoped: boolean;
}

const TENANT_NS_PATTERN = /^tenant:([^:]+):(.+)$/i;

function isPlatformWildcardKey(request?: FastifyRequest): boolean {
  const ctx = request?.authContext;
  if (!ctx) return false;
  return (
    (ctx.keyId === "master-key" || ctx.keyId === "sovereign-key") &&
    ctx.scopes.includes("*")
  );
}

/**
 * Resolves and validates a strict multi-tenant namespace so no tenant can read,
 * inject, or overwrite another tenant's business knowledge or roleplay rules.
 */
export function resolveStrictTenantNamespace(options: {
  request?: FastifyRequest;
  bodyTenantId?: string;
  namespace?: string;
  defaultSubNamespace?: string;
  requireTenant?: boolean;
}): TenantNamespaceResolution {
  const {
    request,
    bodyTenantId,
    namespace,
    defaultSubNamespace = "business_knowledge",
    requireTenant = false,
  } = options;

  const headerTenant =
    typeof request?.headers["x-tenant-id"] === "string"
      ? request.headers["x-tenant-id"].trim()
      : undefined;
  const headerNamespace =
    typeof request?.headers["x-namespace"] === "string"
      ? request.headers["x-namespace"].trim()
      : undefined;

  const cleanBodyTenant = bodyTenantId?.trim() || undefined;
  if (cleanBodyTenant && headerTenant && cleanBodyTenant !== headerTenant) {
    throw new TenantIsolationError(
      "TENANT_CONTEXT_CONFLICT",
      "Body tenantId does not match x-tenant-id header."
    );
  }

  const authCtx = request?.authContext;
  const authScopedTenant =
    authCtx && !isPlatformWildcardKey(request) ? authCtx.tenantId.trim() : undefined;

  const requestedTenant = cleanBodyTenant || headerTenant;
  if (authScopedTenant && requestedTenant && authScopedTenant !== requestedTenant) {
    throw new TenantIsolationError(
      "TENANT_NAMESPACE_MISMATCH",
      "Authenticated API key belongs to a different tenant organization."
    );
  }

  const effectiveTenant = authScopedTenant || requestedTenant;
  const rawNamespace = (namespace || headerNamespace || "").trim();

  if (rawNamespace) {
    const match = TENANT_NS_PATTERN.exec(rawNamespace);
    if (match) {
      const embeddedTenant = match[1].toLowerCase();
      if (!effectiveTenant) {
        throw new TenantIsolationError(
          "TENANT_REQUIRED_FOR_SCOPED_NAMESPACE",
          "Explicit tenantId is required when accessing a tenant-scoped namespace."
        );
      }
      if (embeddedTenant !== effectiveTenant.toLowerCase()) {
        throw new TenantIsolationError(
          "CROSS_TENANT_NAMESPACE_FORBIDDEN",
          "Cross-tenant memory namespace access is strictly prohibited."
        );
      }
      return {
        tenantId: effectiveTenant,
        namespace: `tenant:${effectiveTenant.toLowerCase()}:${match[2]}`,
        isTenantScoped: true,
      };
    }
  }

  if (requireTenant && !effectiveTenant) {
    throw new TenantIsolationError(
      "MISSING_TENANT_ID",
      "tenantId (body or x-tenant-id header) is required for this multi-tenant operation.",
      400
    );
  }

  if (effectiveTenant) {
    const subNs = (rawNamespace || defaultSubNamespace).replace(/^:+/, "");
    return {
      tenantId: effectiveTenant,
      namespace: `tenant:${effectiveTenant.toLowerCase()}:${subNs}`,
      isTenantScoped: true,
    };
  }

  return {
    namespace: rawNamespace || "default",
    isTenantScoped: false,
  };
}
