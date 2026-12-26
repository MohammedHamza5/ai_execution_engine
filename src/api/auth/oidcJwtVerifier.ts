import crypto from "node:crypto";

export interface VerifiedOidcClaims {
  sub: string;
  iss: string;
  role: string;
  aud?: string | string[];
  exp: number;
  email?: string;
}

interface JwkKey {
  kty: string;
  crv?: string;
  x?: string;
  y?: string;
  n?: string;
  e?: string;
  kid?: string;
  alg?: string;
  use?: string;
}

interface CachedJwks {
  keys: Map<string, crypto.KeyObject>;
  fetchedAt: number;
}

const DEFAULT_TRUSTED_ISSUERS = [
  "https://vpsuqwnhlkmharmbcogy.supabase.co/auth/v1",
];

/**
 * Verifies asymmetric OIDC / Supabase Auth JWTs (ES256 / RS256) against the issuer's
 * public /.well-known/jwks.json endpoint using Node's native crypto module.
 * Zero shared secrets in code; rejects anonymous or expired tokens.
 */
export class OidcJwtVerifier {
  private readonly jwksCache = new Map<string, CachedJwks>();
  private readonly cacheTtlMs = 15 * 60 * 1000; // 15 minutes

  public getTrustedIssuers(): Set<string> {
    const rawEnv = process.env.TRUSTED_OIDC_ISSUERS || "";
    const extra = rawEnv
      .split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter(Boolean);
    return new Set([...DEFAULT_TRUSTED_ISSUERS, ...extra]);
  }

  private decodeBase64UrlJson<T>(segment: string): T | null {
    try {
      const json = Buffer.from(segment, "base64url").toString("utf8");
      return JSON.parse(json) as T;
    } catch {
      return null;
    }
  }

  public registerPublicKeyForTesting(issuer: string, kid: string, publicKey: crypto.KeyObject): void {
    const cleanIss = issuer.replace(/\/+$/, "");
    const existing = this.jwksCache.get(cleanIss) ?? {
      keys: new Map<string, crypto.KeyObject>(),
      fetchedAt: Date.now(),
    };
    existing.keys.set(kid, publicKey);
    existing.fetchedAt = Date.now();
    this.jwksCache.set(cleanIss, existing);
  }

  private async getPublicKey(issuer: string, kid: string): Promise<crypto.KeyObject | null> {
    const cleanIss = issuer.replace(/\/+$/, "");
    const now = Date.now();
    const cached = this.jwksCache.get(cleanIss);

    if (cached && now - cached.fetchedAt < this.cacheTtlMs && cached.keys.has(kid)) {
      return cached.keys.get(kid)!;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`${cleanIss}/.well-known/jwks.json`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!res.ok) return cached?.keys.get(kid) ?? null;

      const body = (await res.json()) as { keys?: JwkKey[] };
      const keyMap = new Map<string, crypto.KeyObject>();
      for (const jwk of body.keys ?? []) {
        if (!jwk.kid) continue;
        try {
          const pubKey = crypto.createPublicKey({
            key: jwk as unknown as crypto.JsonWebKey,
            format: "jwk",
          });
          keyMap.set(jwk.kid, pubKey);
        } catch {
          // Ignore unsupported key entries
        }
      }

      this.jwksCache.set(cleanIss, { keys: keyMap, fetchedAt: now });
      return keyMap.get(kid) ?? null;
    } catch {
      return cached?.keys.get(kid) ?? null;
    } finally {
      clearTimeout(timer);
    }
  }

  public async verifyJwt(token: string): Promise<VerifiedOidcClaims | null> {
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    const header = this.decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
    const payload = this.decodeBase64UrlJson<Record<string, unknown>>(payloadB64);
    if (!header || !payload) return null;

    const alg = String(header.alg || "").toUpperCase();
    const kid = String(header.kid || "").trim();
    if (!kid || (alg !== "ES256" && alg !== "RS256")) {
      return null;
    }

    const iss = String(payload.iss || "").trim().replace(/\/+$/, "");
    if (!iss || !this.getTrustedIssuers().has(iss)) {
      return null;
    }

    const exp = Number(payload.exp ?? 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(exp) || exp <= nowSec - 15) {
      return null;
    }

    const sub = String(payload.sub || "").trim();
    const role = String(payload.role || "").trim();
    // Strictly require an authenticated user subject (reject anon role tokens)
    if (!sub || role !== "authenticated") {
      return null;
    }

    const publicKey = await this.getPublicKey(iss, kid);
    if (!publicKey) return null;

    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
    const signature = Buffer.from(sigB64, "base64url");

    const verified =
      alg === "ES256"
        ? crypto.verify(
            "sha256",
            signingInput,
            { key: publicKey, dsaEncoding: "ieee-p1363" },
            signature
          )
        : crypto.verify("RSA-SHA256", signingInput, publicKey, signature);

    if (!verified) return null;

    return {
      sub,
      iss,
      role,
      exp,
      aud: payload.aud as string | string[] | undefined,
      email: typeof payload.email === "string" ? payload.email : undefined,
    };
  }
}

export const oidcJwtVerifier = new OidcJwtVerifier();
