export type KeyCooldownReason = "RPM_COOLDOWN" | "RPD_EXHAUSTED" | "AUTH_DEAD";

interface KeyCooldownEntry {
  until: number;
  reason: KeyCooldownReason;
}

interface ProviderPool {
  keys: string[];
  index: number;
  /** Provider-wide dead/cooldown state (e.g., 401 AUTH_DEAD or legacy markCooldown). */
  globalCooldowns: Map<string, KeyCooldownEntry>;
  /** Granular (key + "::" + model) cooldowns so RPD exhaustion on one model keeps other models alive! */
  modelCooldowns: Map<string, KeyCooldownEntry>;
}

export interface KeySlotSelection {
  apiKey: string;
  slot: number;
  accountId?: string;
}

export interface ClassifiedKeyFault {
  reason: KeyCooldownReason;
  durationMs: number;
  isModelNotFound: boolean;
}

export const RPM_DEFAULT_COOLDOWN_MS = 45_000;
export const RPD_DEFAULT_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours (conservatively re-probed)
export const AUTH_DEAD_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (until restart or re-key)

/**
 * Classifies an upstream error into granular key-pool action without poisoning healthy keys.
 * Returns null for transient network/5xx errors or malformed outputs.
 */
export function classifyErrorForKeyPool(err: unknown): ClassifiedKeyFault | null {
  const obj = (err && typeof err === "object" ? err : {}) as Record<string, unknown>;
  const code = String(obj.code || obj.providerCode || "").toUpperCase();
  const status = Number(obj.status || obj.statusCode || 0);
  const msg = String(obj.message || obj.body || err || "").toLowerCase();
  const retryAfterMs = Number(obj.retryAfterMs || 0);

  if (
    code === "MODEL_NOT_FOUND" ||
    status === 404 ||
    /model_not_found|does not exist|decommissioned|no longer available/.test(msg)
  ) {
    return { reason: "RPM_COOLDOWN", durationMs: 0, isModelNotFound: true };
  }

  if (
    code === "AUTHENTICATION" ||
    code === "AUTHORIZATION" ||
    code === "INVALID_API_KEY" ||
    status === 401 ||
    status === 403 ||
    /invalid_api_key|api key not valid|unauthorized|permission_denied/.test(msg)
  ) {
    return { reason: "AUTH_DEAD", durationMs: AUTH_DEAD_TTL_MS, isModelNotFound: false };
  }

  const isDailyQuota =
    code === "QUOTA_EXHAUSTED" ||
    /insufficient_quota|quota_exceeded|per day|per-day|free-models-per-day|daily|tokens per day|\btpd\b|\brpd\b|requests per day|neurons/.test(
      msg
    );

  if (isDailyQuota) {
    const durationMs =
      retryAfterMs > 60_000 ? Math.min(retryAfterMs, 24 * 60 * 60 * 1000) : RPD_DEFAULT_COOLDOWN_MS;
    return { reason: "RPD_EXHAUSTED", durationMs, isModelNotFound: false };
  }

  const isRateLimit =
    code === "RATE_LIMIT" ||
    status === 429 ||
    /rate_limit|rate limit|tokens per minute|requests per minute|\btpm\b|\brpm\b|too many requests|resource_exhausted/.test(
      msg
    );

  if (isRateLimit) {
    const durationMs =
      retryAfterMs > 0
        ? Math.min(Math.max(retryAfterMs, 5_000), 180_000)
        : RPM_DEFAULT_COOLDOWN_MS;
    return { reason: "RPM_COOLDOWN", durationMs, isModelNotFound: false };
  }

  return null;
}

export class KeyPoolManager {
  private static instance: KeyPoolManager;
  private pools: Map<string, ProviderPool> = new Map();
  private cloudflareAccountId: string = "";

  private constructor() {
    this.initPools();
  }

  public static getInstance(): KeyPoolManager {
    if (!KeyPoolManager.instance) {
      KeyPoolManager.instance = new KeyPoolManager();
    }
    return KeyPoolManager.instance;
  }

  private initPools(): void {
    const knownProviders = [
      "groq",
      "openrouter",
      "gemini",
      "cerebras",
      "mistral",
      "deepseek",
      "sambanova",
      "together",
      "cohere",
      "apinex",
    ];

    for (const prov of knownProviders) {
      const keys = this.extractKeys(`${prov.toUpperCase()}_API_KEY`);
      this.registerPool(prov, keys);
    }

    const cfKeys = this.extractKeys("CLOUDFLARE_API_TOKEN");
    this.cloudflareAccountId =
      process.env.CLOUDFLARE_ACCOUNT_ID_1 || process.env.CLOUDFLARE_ACCOUNT_ID || "";
    this.registerPool("cloudflare", cfKeys);
  }

  private extractKeys(prefix: string): string[] {
    const found = new Set<string>();
    for (const [k, v] of Object.entries(process.env)) {
      if (k === prefix || k.startsWith(`${prefix}_`)) {
        const val = v?.trim();
        if (val && !val.startsWith("simulated") && !val.startsWith("test-")) {
          found.add(val);
        }
      }
    }
    if (found.size === 0) {
      for (const [k, v] of Object.entries(process.env)) {
        if (k === prefix || k.startsWith(`${prefix}_`)) {
          const val = v?.trim();
          if (val) found.add(val);
        }
      }
    }
    return Array.from(found);
  }

  private registerPool(name: string, keys: string[]): void {
    this.pools.set(name, {
      keys,
      index: 0,
      globalCooldowns: new Map(),
      modelCooldowns: new Map(),
    });
  }

  private modelKey(apiKey: string, model: string): string {
    return `${apiKey}::${model.toLowerCase().trim()}`;
  }

  private getActiveCooldown(
    pool: ProviderPool,
    apiKey: string,
    model?: string,
    now = Date.now()
  ): KeyCooldownEntry | null {
    const global = pool.globalCooldowns.get(apiKey);
    if (global) {
      if (now < global.until) return global;
      pool.globalCooldowns.delete(apiKey);
    }
    if (model) {
      const mk = this.modelKey(apiKey, model);
      const mc = pool.modelCooldowns.get(mk);
      if (mc) {
        if (now < mc.until) return mc;
        pool.modelCooldowns.delete(mk);
      }
    }
    return null;
  }

  /**
   * Replaces keys for a provider in unit tests without mutating process.env globally.
   */
  public setKeysForTesting(provider: string, keys: string[], accountId?: string): void {
    this.registerPool(provider.toLowerCase(), [...keys]);
    if (provider.toLowerCase() === "cloudflare" && accountId !== undefined) {
      this.cloudflareAccountId = accountId;
    }
  }

  public clearAllCooldowns(): void {
    for (const pool of this.pools.values()) {
      pool.globalCooldowns.clear();
      pool.modelCooldowns.clear();
      pool.index = 0;
    }
  }

  public reloadFromEnv(): void {
    this.pools.clear();
    this.initPools();
  }

  /**
   * Selects the next healthy key for a specific (provider, model), rotating round-robin
   * and skipping AUTH_DEAD keys, model-specific cooldowns, and keys already tried in this request.
   * Returns null immediately if zero healthy keys remain (no wasted retries on dead keys!).
   */
  public getNextKeyForModel(
    provider: string,
    model: string,
    excludeKeys?: ReadonlySet<string>
  ): KeySlotSelection | null {
    const prov = provider.toLowerCase();
    const pool = this.pools.get(prov);
    if (!pool || pool.keys.length === 0) return null;

    const now = Date.now();
    for (let i = 0; i < pool.keys.length; i++) {
      const idx = (pool.index + i) % pool.keys.length;
      const key = pool.keys[idx];
      if (excludeKeys?.has(key)) continue;
      if (this.getActiveCooldown(pool, key, model, now)) continue;

      pool.index = (idx + 1) % pool.keys.length;
      return {
        apiKey: key,
        slot: idx + 1,
        accountId: prov === "cloudflare" ? this.cloudflareAccountId : undefined,
      };
    }

    return null;
  }

  /**
   * Legacy helper kept for backward compatibility (embeddings, probes, discovery).
   */
  public getNextKey(provider: string): { apiKey: string; accountId?: string } | null {
    const prov = provider.toLowerCase();
    const pool = this.pools.get(prov);
    if (!pool || pool.keys.length === 0) return null;

    const now = Date.now();
    for (let i = 0; i < pool.keys.length; i++) {
      const idx = (pool.index + i) % pool.keys.length;
      const key = pool.keys[idx];
      if (!this.getActiveCooldown(pool, key, undefined, now)) {
        pool.index = (idx + 1) % pool.keys.length;
        return {
          apiKey: key,
          accountId: prov === "cloudflare" ? this.cloudflareAccountId : undefined,
        };
      }
    }

    // Fallback to earliest expiring non-dead key (if any)
    let earliestKey: string | null = null;
    let earliestTime = Infinity;
    for (const key of pool.keys) {
      const entry = pool.globalCooldowns.get(key);
      if (entry?.reason === "AUTH_DEAD") continue;
      const t = entry?.until ?? 0;
      if (t < earliestTime) {
        earliestTime = t;
        earliestKey = key;
      }
    }
    if (!earliestKey) return null;
    return {
      apiKey: earliestKey,
      accountId: prov === "cloudflare" ? this.cloudflareAccountId : undefined,
    };
  }

  public getTotalKeys(provider: string): number {
    return this.pools.get(provider.toLowerCase())?.keys.length ?? 0;
  }

  public getHealthyKeyCountForModel(provider: string, model: string): number {
    const pool = this.pools.get(provider.toLowerCase());
    if (!pool || pool.keys.length === 0) return 0;
    const now = Date.now();
    let active = 0;
    for (const key of pool.keys) {
      if (!this.getActiveCooldown(pool, key, model, now)) active++;
    }
    return active;
  }

  public markCooldown(provider: string, apiKey: string, durationMs = RPM_DEFAULT_COOLDOWN_MS): void {
    const pool = this.pools.get(provider.toLowerCase());
    if (pool) {
      pool.globalCooldowns.set(apiKey, {
        until: Date.now() + Math.max(1_000, durationMs),
        reason: "RPM_COOLDOWN",
      });
    }
  }

  public markModelCooldown(
    provider: string,
    apiKey: string,
    model: string,
    reason: KeyCooldownReason,
    durationMs?: number
  ): void {
    const pool = this.pools.get(provider.toLowerCase());
    if (!pool) return;

    if (reason === "AUTH_DEAD") {
      this.markAuthDead(provider, apiKey);
      return;
    }
    const effectiveDuration =
      durationMs && durationMs > 0
        ? durationMs
        : reason === "RPD_EXHAUSTED"
          ? RPD_DEFAULT_COOLDOWN_MS
          : RPM_DEFAULT_COOLDOWN_MS;
    pool.modelCooldowns.set(this.modelKey(apiKey, model), {
      until: Date.now() + effectiveDuration,
      reason,
    });
  }

  public markAuthDead(provider: string, apiKey: string): void {
    const pool = this.pools.get(provider.toLowerCase());
    if (!pool) return;
    pool.globalCooldowns.set(apiKey, {
      until: Date.now() + AUTH_DEAD_TTL_MS,
      reason: "AUTH_DEAD",
    });
  }

  /**
   * Computes earliest seconds until any non-dead key across the provided candidates recovers.
   */
  public getEarliestRetryAfterSec(
    candidates?: ReadonlyArray<{ provider: string; model: string }>
  ): number {
    const now = Date.now();
    let earliestUntil = Infinity;

    if (candidates && candidates.length > 0) {
      for (const c of candidates) {
        const pool = this.pools.get(c.provider.toLowerCase());
        if (!pool) continue;
        for (const key of pool.keys) {
          const entry = this.getActiveCooldown(pool, key, c.model, now);
          if (!entry) return 0;
          if (entry.reason === "AUTH_DEAD") continue;
          if (entry.until < earliestUntil) earliestUntil = entry.until;
        }
      }
    } else {
      for (const pool of this.pools.values()) {
        for (const key of pool.keys) {
          const global = pool.globalCooldowns.get(key);
          if (global?.reason === "AUTH_DEAD") continue;
          if (!global || now >= global.until) {
            return 0;
          }
          if (global.until < earliestUntil) {
            earliestUntil = global.until;
          }
        }
        for (const entry of pool.modelCooldowns.values()) {
          if (entry.reason !== "AUTH_DEAD" && entry.until > now && entry.until < earliestUntil) {
            earliestUntil = entry.until;
          }
        }
      }
    }

    if (!Number.isFinite(earliestUntil)) {
      return 60;
    }
    return Math.max(5, Math.min(3600, Math.ceil((earliestUntil - now) / 1000)));
  }

  public getStats(): Record<string, { totalKeys: number; activeKeys: number }> {
    const now = Date.now();
    const stats: Record<string, { totalKeys: number; activeKeys: number }> = {};
    for (const [name, pool] of this.pools.entries()) {
      let active = 0;
      for (const key of pool.keys) {
        if (!this.getActiveCooldown(pool, key, undefined, now)) active++;
      }
      stats[name] = { totalKeys: pool.keys.length, activeKeys: active };
    }
    return stats;
  }

  /**
   * Safe diagnostic summary for /v1/fleet/stats — NEVER exposes any API key material.
   */
  public getDetailedStats(): {
    providers: Record<
      string,
      {
        totalKeys: number;
        activeKeys: number;
        authDeadKeys: number;
        rpmCooldownKeys: number;
        modelCooldownEntries: number;
        slots: Array<{ slot: number; status: "active" | "rpm_cooldown" | "auth_dead" }>;
      }
    >;
    activeModelCooldowns: Array<{
      provider: string;
      model: string;
      blockedKeys: number;
      reasons: KeyCooldownReason[];
      nextRecoverSec: number;
    }>;
    earliestRetryAfterSec: number;
  } {
    const now = Date.now();
    const providers: Record<
      string,
      {
        totalKeys: number;
        activeKeys: number;
        authDeadKeys: number;
        rpmCooldownKeys: number;
        modelCooldownEntries: number;
        slots: Array<{ slot: number; status: "active" | "rpm_cooldown" | "auth_dead" }>;
      }
    > = {};
    const activeModelCooldowns: Array<{
      provider: string;
      model: string;
      blockedKeys: number;
      reasons: KeyCooldownReason[];
      nextRecoverSec: number;
    }> = [];

    for (const [name, pool] of this.pools.entries()) {
      let active = 0;
      let dead = 0;
      let rpm = 0;
      const slots: Array<{ slot: number; status: "active" | "rpm_cooldown" | "auth_dead" }> = [];

      pool.keys.forEach((key, idx) => {
        const entry = this.getActiveCooldown(pool, key, undefined, now);
        if (!entry) {
          active++;
          slots.push({ slot: idx + 1, status: "active" });
        } else if (entry.reason === "AUTH_DEAD") {
          dead++;
          slots.push({ slot: idx + 1, status: "auth_dead" });
        } else {
          rpm++;
          slots.push({ slot: idx + 1, status: "rpm_cooldown" });
        }
      });

      const byModel = new Map<
        string,
        { blocked: number; reasons: Set<KeyCooldownReason>; earliestUntil: number }
      >();
      let modelCooldownEntries = 0;
      for (const [mk, entry] of pool.modelCooldowns.entries()) {
        if (now >= entry.until) {
          pool.modelCooldowns.delete(mk);
          continue;
        }
        modelCooldownEntries++;
        const sep = mk.lastIndexOf("::");
        const model = sep >= 0 ? mk.slice(sep + 2) : "unknown";
        const agg = byModel.get(model) || {
          blocked: 0,
          reasons: new Set<KeyCooldownReason>(),
          earliestUntil: Infinity,
        };
        agg.blocked++;
        agg.reasons.add(entry.reason);
        if (entry.until < agg.earliestUntil) agg.earliestUntil = entry.until;
        byModel.set(model, agg);
      }

      for (const [model, agg] of byModel.entries()) {
        activeModelCooldowns.push({
          provider: name,
          model,
          blockedKeys: agg.blocked,
          reasons: Array.from(agg.reasons),
          nextRecoverSec: Math.max(1, Math.ceil((agg.earliestUntil - now) / 1000)),
        });
      }

      providers[name] = {
        totalKeys: pool.keys.length,
        activeKeys: active,
        authDeadKeys: dead,
        rpmCooldownKeys: rpm,
        modelCooldownEntries,
        slots,
      };
    }

    return {
      providers,
      activeModelCooldowns,
      earliestRetryAfterSec: this.getEarliestRetryAfterSec(),
    };
  }
}

export const keyPoolManager = KeyPoolManager.getInstance();
