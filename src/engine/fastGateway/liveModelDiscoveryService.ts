import { keyPoolManager } from "./keyPoolManager.js";

export interface LiveProviderSnapshot {
  provider: string;
  models: string[];
  visionModels: string[];
  fetchedAt: number;
}

/**
 * Periodically discovers active models from live provider /models APIs (6-hour TTL)
 * so deprecated or rotated free models are detected dynamically without manual deploys.
 */
export class LiveModelDiscoveryService {
  private static instance: LiveModelDiscoveryService;
  private readonly cache: Map<string, LiveProviderSnapshot> = new Map();
  private readonly ttlMs = 6 * 60 * 60 * 1000; // 6 hours
  private refreshInFlight: Promise<void> | null = null;

  public static getInstance(): LiveModelDiscoveryService {
    if (!LiveModelDiscoveryService.instance) {
      LiveModelDiscoveryService.instance = new LiveModelDiscoveryService();
    }
    return LiveModelDiscoveryService.instance;
  }

  public getCachedFreeOpenRouterVisionModels(): string[] {
    const snap = this.cache.get("openrouter");
    if (snap && snap.visionModels.length > 0) {
      return ["openrouter/free", ...snap.visionModels.slice(0, 3)];
    }
    return ["openrouter/free"];
  }

  public getCachedGroqVisionModels(): string[] {
    const snap = this.cache.get("groq");
    if (snap && snap.visionModels.length > 0) {
      return snap.visionModels;
    }
    return ["qwen/qwen3.8-27b"];
  }

  public triggerBackgroundRefreshIfStale(): void {
    const now = Date.now();
    const orSnap = this.cache.get("openrouter");
    if (orSnap && now - orSnap.fetchedAt < this.ttlMs) {
      return;
    }
    if (this.refreshInFlight) return;
    this.refreshInFlight = this.refreshAll()
      .catch(() => {})
      .finally(() => {
        this.refreshInFlight = null;
      });
  }

  public async refreshAll(): Promise<void> {
    await Promise.allSettled([this.refreshGroq(), this.refreshOpenRouter()]);
  }

  private async refreshGroq(): Promise<void> {
    const keyInfo = keyPoolManager.getNextKey("groq");
    if (!keyInfo || keyInfo.apiKey.startsWith("simulated")) return;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${keyInfo.apiKey}` },
        signal: controller.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as any;
      const ids: string[] = Array.isArray(data?.data)
        ? data.data.map((m: any) => String(m.id || "")).filter(Boolean)
        : [];
      const visionModels = ids.filter(
        (id) =>
          id.includes("qwen3.8") ||
          id.includes("llama-4-scout") ||
          id.includes("llama-4-maverick") ||
          id.includes("vision")
      );
      this.cache.set("groq", {
        provider: "groq",
        models: ids,
        visionModels: visionModels.length > 0 ? visionModels : ["qwen/qwen3.8-27b"],
        fetchedAt: Date.now(),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async refreshOpenRouter(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch("https://openrouter.ai/api/v1/models", {
        signal: controller.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as any;
      const list: any[] = Array.isArray(data?.data) ? data.data : [];
      const freeModels: string[] = [];
      const freeVisionModels: string[] = [];

      for (const m of list) {
        const id = String(m?.id || "");
        if (!id) continue;
        const promptPrice = Number(m?.pricing?.prompt ?? 1);
        const isFree = id.endsWith(":free") || promptPrice === 0;
        if (!isFree) continue;
        freeModels.push(id);
        const inputMods: string[] = Array.isArray(m?.architecture?.input_modalities)
          ? m.architecture.input_modalities
          : [];
        const modalityStr = String(m?.architecture?.modality || "");
        if (inputMods.includes("image") || modalityStr.includes("image")) {
          freeVisionModels.push(id);
        }
      }

      this.cache.set("openrouter", {
        provider: "openrouter",
        models: freeModels,
        visionModels: freeVisionModels,
        fetchedAt: Date.now(),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

export const liveModelDiscoveryService = LiveModelDiscoveryService.getInstance();
