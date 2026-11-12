import { randomUUID } from "node:crypto";
import {
  AiToolCallProposal,
  ExternalMcpInvocationResult,
  ExternalMcpServerCategory,
  ExternalMcpServerConfig,
  ExternalMcpServerPublicView,
  JsonRpcResponse,
  McpToolMutability,
} from "./types.js";
import {
  DnsLookupFn,
  SsrfValidationError,
  assertPublicDnsResolution,
  validateExternalMcpUrl,
} from "./ssrfGuard.js";

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 5000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30000;

interface StoredExternalServer {
  tenantId: string;
  serverId: string;
  displayName: string;
  category: ExternalMcpServerCategory;
  endpointUrl: string;
  timeoutMs: number;
  readOnlyTools: Set<string>;
  mutatingTools: Set<string>;
  authHeaderName?: string;
  authSecret?: string;
  enabled: boolean;
  registeredAt: string;
}

export class ExternalMcpBridgeError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ExternalMcpBridgeError";
    this.code = code;
  }
}

export interface InvokeExternalMcpParams {
  tenantId: string;
  serverId: string;
  toolName: string;
  arguments?: Record<string, unknown>;
  channelPolicyMode?: "require_approval" | "observe_draft_only";
  summaryAr?: string;
  evidenceSnippet?: string;
}

/**
 * Multi-tenant isolated bridge for external MCP servers (Google Calendar, Cal.com,
 * Google Sheets, external ERP/CRM) with SSRF protection, strict timeouts, and
 * fail-closed `read_only` vs `mutating -> AiToolCallProposal` governance.
 */
export class McpExternalBridge {
  private readonly serversByTenant = new Map<string, Map<string, StoredExternalServer>>();
  private readonly fetchFn: FetchLike;
  private readonly dnsLookupFn?: DnsLookupFn;

  constructor(options?: { fetchFn?: FetchLike; dnsLookupFn?: DnsLookupFn }) {
    this.fetchFn = options?.fetchFn ?? ((url, init) => fetch(url, init));
    this.dnsLookupFn = options?.dnsLookupFn;
  }

  public registerServer(config: ExternalMcpServerConfig): ExternalMcpServerPublicView {
    const tenantId = this.normalizeRequiredId(config.tenantId, "tenantId");
    const serverId = this.normalizeRequiredId(config.serverId, "serverId");
    const displayName = config.displayName?.trim() || serverId;

    const validatedUrl = validateExternalMcpUrl(config.endpointUrl);
    const timeoutMs = this.clampTimeout(config.timeoutMs);

    const readOnlyTools = new Set(
      (config.readOnlyTools ?? []).map((t) => t.trim()).filter(Boolean)
    );
    const mutatingTools = new Set(
      (config.mutatingTools ?? []).map((t) => t.trim()).filter(Boolean)
    );

    const stored: StoredExternalServer = {
      tenantId,
      serverId,
      displayName,
      category: config.category,
      endpointUrl: validatedUrl.toString(),
      timeoutMs,
      readOnlyTools,
      mutatingTools,
      authHeaderName: config.authHeaderName?.trim() || undefined,
      authSecret: config.authSecret?.trim() || undefined,
      enabled: config.enabled !== false,
      registeredAt: new Date().toISOString(),
    };

    let tenantMap = this.serversByTenant.get(tenantId);
    if (!tenantMap) {
      tenantMap = new Map<string, StoredExternalServer>();
      this.serversByTenant.set(tenantId, tenantMap);
    }
    tenantMap.set(serverId, stored);

    return this.toPublicView(stored);
  }

  public unregisterServer(tenantId: string, serverId: string): boolean {
    const cleanTenant = this.normalizeRequiredId(tenantId, "tenantId");
    const cleanServer = this.normalizeRequiredId(serverId, "serverId");
    const map = this.serversByTenant.get(cleanTenant);
    if (!map) return false;
    return map.delete(cleanServer);
  }

  public clearTenant(tenantId: string): void {
    const cleanTenant = tenantId.trim().toLowerCase();
    if (cleanTenant) this.serversByTenant.delete(cleanTenant);
  }

  public listServers(tenantId: string): ExternalMcpServerPublicView[] {
    const cleanTenant = this.normalizeRequiredId(tenantId, "tenantId");
    const map = this.serversByTenant.get(cleanTenant);
    if (!map) return [];
    return Array.from(map.values(), (s) => this.toPublicView(s));
  }

  public findFirstEnabledByCategory(
    tenantId: string,
    categories: ExternalMcpServerCategory[]
  ): ExternalMcpServerPublicView | undefined {
    const cleanTenant = tenantId.trim().toLowerCase();
    const map = this.serversByTenant.get(cleanTenant);
    if (!map) return undefined;
    for (const s of map.values()) {
      if (s.enabled && categories.includes(s.category)) {
        return this.toPublicView(s);
      }
    }
    return undefined;
  }

  /**
   * Fail-closed tool classification: explicit mutating list overrides;
   * only explicitly registered read-only tools execute directly without approval.
   */
  public classifyTool(tenantId: string, serverId: string, toolName: string): McpToolMutability {
    const server = this.requireTenantServer(tenantId, serverId);
    const cleanTool = toolName.trim();
    if (server.mutatingTools.has(cleanTool)) return "mutating";
    if (server.readOnlyTools.has(cleanTool)) return "read_only";
    return "mutating";
  }

  public async invokeTool(params: InvokeExternalMcpParams): Promise<ExternalMcpInvocationResult> {
    const tenantId = this.normalizeRequiredId(params.tenantId, "tenantId");
    const serverId = this.normalizeRequiredId(params.serverId, "serverId");
    const toolName = this.normalizeRequiredId(params.toolName, "toolName");
    const server = this.requireTenantServer(tenantId, serverId);

    if (!server.enabled) {
      throw new ExternalMcpBridgeError(
        "EXTERNAL_MCP_DISABLED",
        `External MCP server '${serverId}' is disabled for tenant '${tenantId}'.`
      );
    }

    const classification = this.classifyTool(tenantId, serverId, toolName);
    const args = params.arguments ?? {};

    if (classification === "mutating") {
      const proposal: AiToolCallProposal = {
        proposalId: `prop-${randomUUID()}`,
        tenantId,
        name: toolName,
        classification: "mutating",
        source: "external_mcp",
        externalServerId: server.serverId,
        arguments: args,
        requiresApproval: true,
        channelPolicyMode: params.channelPolicyMode ?? "require_approval",
        status: "pending_abop_approval",
        summaryAr:
          params.summaryAr?.trim() ||
          `طلب تنفيذ أداة تعديل خارجية (${toolName}) عبر الخادم (${server.displayName}) بانتظار اعتماد ABOP.`,
        evidenceSnippet: params.evidenceSnippet,
        createdAt: new Date().toISOString(),
      };
      return {
        executed: false,
        classification: "mutating",
        tenantId,
        serverId: server.serverId,
        toolName,
        proposal,
      };
    }

    // Re-validate SSRF & DNS resolution immediately before outbound network call
    const parsedUrl = validateExternalMcpUrl(server.endpointUrl);
    await assertPublicDnsResolution(parsedUrl, this.dnsLookupFn);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (server.authSecret) {
      const headerName = server.authHeaderName || "Authorization";
      headers[headerName] =
        headerName.toLowerCase() === "authorization" && !server.authSecret.includes(" ")
          ? `Bearer ${server.authSecret}`
          : server.authSecret;
    }

    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: { name: toolName, arguments: args },
    });

    const data = await this.dispatchWithTimeout(parsedUrl.toString(), headers, payload, server.timeoutMs);
    return {
      executed: true,
      classification: "read_only",
      tenantId,
      serverId: server.serverId,
      toolName,
      data,
    };
  }

  private async dispatchWithTimeout(
    url: string,
    headers: Record<string, string>,
    body: string,
    timeoutMs: number
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let raceTimer: ReturnType<typeof setTimeout> | undefined;

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        raceTimer = setTimeout(
          () => reject(new ExternalMcpBridgeError("EXTERNAL_MCP_TIMEOUT", `Request timed out after ${timeoutMs}ms.`)),
          timeoutMs + 10
        );
      });

      const response = await Promise.race([
        this.fetchFn(url, { method: "POST", headers, body, signal: controller.signal }),
        timeoutPromise,
      ]);

      if (!response.ok) {
        throw new ExternalMcpBridgeError(
          "EXTERNAL_MCP_HTTP_ERROR",
          `External MCP server responded with HTTP ${response.status}.`
        );
      }

      const rpc = (await response.json()) as JsonRpcResponse;
      if (rpc?.error) {
        throw new ExternalMcpBridgeError(
          "EXTERNAL_MCP_RPC_ERROR",
          rpc.error.message || "External MCP JSON-RPC error."
        );
      }
      return rpc?.result ?? rpc;
    } catch (err: unknown) {
      if (err instanceof ExternalMcpBridgeError || err instanceof SsrfValidationError) {
        throw err;
      }
      if (err instanceof Error && err.name === "AbortError") {
        throw new ExternalMcpBridgeError(
          "EXTERNAL_MCP_TIMEOUT",
          `External MCP request aborted after ${timeoutMs}ms timeout.`
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new ExternalMcpBridgeError("EXTERNAL_MCP_TRANSPORT_ERROR", message);
    } finally {
      clearTimeout(timer);
      if (raceTimer !== undefined) clearTimeout(raceTimer);
    }
  }

  private requireTenantServer(tenantId: string, serverId: string): StoredExternalServer {
    const cleanTenant = this.normalizeRequiredId(tenantId, "tenantId");
    const cleanServer = this.normalizeRequiredId(serverId, "serverId");
    const server = this.serversByTenant.get(cleanTenant)?.get(cleanServer);
    if (!server) {
      throw new ExternalMcpBridgeError(
        "EXTERNAL_MCP_SERVER_NOT_FOUND",
        `External MCP server '${cleanServer}' is not registered for tenant '${cleanTenant}'.`
      );
    }
    return server;
  }

  private clampTimeout(raw?: number): number {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_TIMEOUT_MS;
    return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(raw)));
  }

  private normalizeRequiredId(value: string | undefined, label: string): string {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (!normalized) {
      throw new ExternalMcpBridgeError("INVALID_ARGUMENT", `${label} is required.`);
    }
    return normalized;
  }

  private toPublicView(s: StoredExternalServer): ExternalMcpServerPublicView {
    return {
      tenantId: s.tenantId,
      serverId: s.serverId,
      displayName: s.displayName,
      category: s.category,
      endpointUrl: s.endpointUrl,
      timeoutMs: s.timeoutMs,
      readOnlyTools: Array.from(s.readOnlyTools),
      mutatingTools: Array.from(s.mutatingTools),
      hasAuthConfigured: Boolean(s.authSecret),
      enabled: s.enabled,
      registeredAt: s.registeredAt,
    };
  }
}

export const mcpExternalBridge = new McpExternalBridge();
