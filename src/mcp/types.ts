export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type McpToolMutability = "read_only" | "mutating";

export interface McpToolParameterProperty {
  type: string;
  description?: string;
  enum?: string[];
  default?: unknown;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  mutability?: McpToolMutability;
  inputSchema: {
    type: "object";
    properties: Record<string, McpToolParameterProperty>;
    required?: string[];
  };
}

export interface McpTextContent {
  type: "text";
  text: string;
}

export interface McpToolCallResult {
  content: McpTextContent[];
  isError?: boolean;
}

export type ExternalMcpServerCategory = "calendar" | "catalog" | "crm" | "sheets" | "erp" | "custom";

export interface ExternalMcpServerConfig {
  tenantId: string;
  serverId: string;
  displayName: string;
  category: ExternalMcpServerCategory;
  endpointUrl: string;
  timeoutMs?: number;
  readOnlyTools?: string[];
  mutatingTools?: string[];
  authHeaderName?: string;
  authSecret?: string;
  enabled?: boolean;
}

export interface ExternalMcpServerPublicView {
  tenantId: string;
  serverId: string;
  displayName: string;
  category: ExternalMcpServerCategory;
  endpointUrl: string;
  timeoutMs: number;
  readOnlyTools: string[];
  mutatingTools: string[];
  hasAuthConfigured: boolean;
  enabled: boolean;
  registeredAt: string;
}

export interface AiToolCallProposal {
  proposalId: string;
  tenantId: string;
  name: string;
  classification: "mutating";
  source: "external_mcp" | "abop_mcp_domain";
  externalServerId?: string;
  arguments: Record<string, unknown>;
  requiresApproval: true;
  channelPolicyMode: "require_approval" | "observe_draft_only";
  status: "pending_abop_approval";
  summaryAr: string;
  evidenceSnippet?: string;
  createdAt: string;
}

export interface ExternalMcpInvocationResult {
  executed: boolean;
  classification: McpToolMutability;
  tenantId: string;
  serverId: string;
  toolName: string;
  data?: unknown;
  proposal?: AiToolCallProposal;
}
