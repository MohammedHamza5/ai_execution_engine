import { randomUUID } from "node:crypto";
import { db } from "../db/client.js";

export interface MemoryRecord {
  id: string;
  namespace: string;
  content: string;
  metadata: Record<string, any>;
  embedding: number[];
  createdAt: string;
  score?: number;
}

export class VectorMemoryStore {
  private localStore: Map<string, MemoryRecord[]> = new Map();
  private hydratedNamespaces: Set<string> = new Set();
  private dbInitialized = false;

  public async initDb(): Promise<void> {
    if (this.dbInitialized) return;
    try {
      await db.query(`
        CREATE SCHEMA IF NOT EXISTS system;
        CREATE TABLE IF NOT EXISTS system.agent_memories (
          id UUID PRIMARY KEY,
          namespace TEXT NOT NULL,
          content TEXT NOT NULL,
          metadata JSONB DEFAULT '{}',
          embedding FLOAT8[] NOT NULL,
          created_at TIMESTAMPTZ DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_agent_memories_namespace 
        ON system.agent_memories(namespace);
      `);
      this.dbInitialized = true;
    } catch {
      // Postgres unavailable; gracefully rely on local autonomous store
    }
  }

  public async hydrateNamespace(namespace: string): Promise<void> {
    const ns = namespace.toLowerCase();
    if (this.hydratedNamespaces.has(ns)) return;
    try {
      await this.initDb();
      if (!this.dbInitialized) return;
      const res = await db.query(
        `SELECT id, namespace, content, metadata, embedding, created_at
         FROM system.agent_memories
         WHERE namespace = $1
         ORDER BY created_at ASC`,
        [ns]
      );
      const localExisting = this.localStore.get(ns) || [];
      const seenIds = new Set(localExisting.map((r) => r.id));
      const merged: MemoryRecord[] = [...localExisting];
      for (const row of res.rows) {
        if (seenIds.has(row.id)) continue;
        merged.push({
          id: row.id,
          namespace: row.namespace,
          content: row.content,
          metadata: row.metadata || {},
          embedding: Array.isArray(row.embedding) ? row.embedding.map(Number) : [],
          createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        });
      }
      if (merged.length > 0) {
        this.localStore.set(ns, merged);
      }
      this.hydratedNamespaces.add(ns);
    } catch {
      // Postgres unavailable; continue with local store
    }
  }

  public async store(
    namespace: string,
    content: string,
    embedding: number[],
    metadata: Record<string, any> = {}
  ): Promise<MemoryRecord> {
    const record: MemoryRecord = {
      id: randomUUID(),
      namespace: namespace.toLowerCase(),
      content,
      metadata,
      embedding,
      createdAt: new Date().toISOString(),
    };

    // Store in local autonomous memory
    const existing = this.localStore.get(record.namespace) || [];
    existing.push(record);
    this.localStore.set(record.namespace, existing);

    // Attempt PostgreSQL persistence
    try {
      await this.initDb();
      if (this.dbInitialized) {
        await db.query(
          `INSERT INTO system.agent_memories (id, namespace, content, metadata, embedding, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [record.id, record.namespace, record.content, JSON.stringify(record.metadata), record.embedding, record.createdAt]
        );
      }
    } catch {
      // Retained in local store
    }

    return record;
  }

  public async search(
    namespace: string,
    queryEmbedding: number[],
    topK = 5,
    minScore = -1.0
  ): Promise<MemoryRecord[]> {
    const ns = namespace.toLowerCase();
    if (!this.hydratedNamespaces.has(ns)) {
      await this.hydrateNamespace(ns);
    }
    const records = this.localStore.get(ns) || [];

    const scored = records
      .map((rec) => ({
        ...rec,
        score: this.cosineSimilarity(rec.embedding, queryEmbedding),
      }))
      .filter((rec) => (rec.score ?? 0) >= minScore)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .slice(0, topK);

    return scored;
  }

  public cosineSimilarity(vecA: number[], vecB: number[]): number {
    if (vecA.length !== vecB.length || vecA.length === 0) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < vecA.length; i++) {
      const a = vecA[i];
      const b = vecB[i];
      dot += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
  }

  public clearNamespace(namespace: string): void {
    const ns = namespace.toLowerCase();
    this.localStore.delete(ns);
    this.hydratedNamespaces.delete(ns);
  }

  public async clearNamespaceAsync(namespace: string): Promise<number> {
    const ns = namespace.toLowerCase();
    const localCount = (this.localStore.get(ns) || []).length;
    this.localStore.delete(ns);
    this.hydratedNamespaces.add(ns);

    try {
      await this.initDb();
      if (this.dbInitialized) {
        const res = await db.query(
          `DELETE FROM system.agent_memories WHERE namespace = $1`,
          [ns]
        );
        return Math.max(localCount, res.rowCount ?? 0);
      }
    } catch {
      // Local store deletion already applied
    }
    return localCount;
  }

  public listNamespace(namespace: string): MemoryRecord[] {
    return [...(this.localStore.get(namespace.toLowerCase()) || [])];
  }

  public async listNamespaceAsync(namespace: string): Promise<MemoryRecord[]> {
    const ns = namespace.toLowerCase();
    if (!this.hydratedNamespaces.has(ns)) {
      await this.hydrateNamespace(ns);
    }
    return [...(this.localStore.get(ns) || [])];
  }

  public async deleteRecord(namespace: string, recordId: string): Promise<boolean> {
    const ns = namespace.toLowerCase();
    const existing = this.localStore.get(ns) || [];
    const next = existing.filter((r) => r.id !== recordId);
    const removed = next.length !== existing.length;
    if (removed) {
      this.localStore.set(ns, next);
    }

    try {
      await this.initDb();
      if (this.dbInitialized) {
        const res = await db.query(
          `DELETE FROM system.agent_memories WHERE id = $1 AND namespace = $2`,
          [recordId, ns]
        );
        return removed || (res.rowCount ?? 0) > 0;
      }
    } catch {
      // Local store deletion already applied
    }
    return removed;
  }

  public clearTenant(tenantId: string): void {
    const prefix = `tenant:${tenantId.toLowerCase()}:`;
    for (const key of Array.from(this.localStore.keys())) {
      if (key.startsWith(prefix)) {
        this.localStore.delete(key);
      }
    }
    for (const key of Array.from(this.hydratedNamespaces.values())) {
      if (key.startsWith(prefix)) {
        this.hydratedNamespaces.delete(key);
      }
    }
  }

  public async clearTenantAsync(tenantId: string): Promise<void> {
    const prefix = `tenant:${tenantId.toLowerCase()}:`;
    this.clearTenant(tenantId);
    try {
      await this.initDb();
      if (this.dbInitialized) {
        await db.query(
          `DELETE FROM system.agent_memories WHERE namespace LIKE $1`,
          [`${prefix}%`]
        );
      }
    } catch {
      // Local store deletion already applied
    }
  }
}

export const vectorMemory = new VectorMemoryStore();
