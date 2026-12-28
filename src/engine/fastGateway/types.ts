import { StructuredToolCall } from "../../domain/copilot/types.js";
import type { MessageContentPart } from "../../adapters/types.js";
import type { ModelIntelligenceReport } from "./modelIntelligenceService.js";

export type Role = "system" | "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string | MessageContentPart[];
}

export interface ResponseFormat {
  type: "text" | "json_object";
}

export type ChatCopilotMode = "standard" | "intake" | "roleplay" | "feedback_learn";

export interface ChatCompletionRequest {
  model?: string;
  models?: string[];
  namespace?: string;
  tenantId?: string;
  mode?: ChatCopilotMode;
  messages: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
  thinking_budget?: number;
  response_format?: ResponseFormat;
  skip_memory?: boolean;
}

export class AllProvidersExhaustedError extends Error {
  public readonly code = "ALL_PROVIDERS_EXHAUSTED";
  public readonly earliestRetryAfterSec: number;
  public readonly attemptedCandidates: number;

  constructor(message: string, earliestRetryAfterSec = 60, attemptedCandidates = 0) {
    super(message);
    this.name = "AllProvidersExhaustedError";
    this.earliestRetryAfterSec = Math.max(5, Math.round(earliestRetryAfterSec));
    this.attemptedCandidates = attemptedCandidates;
  }
}

export interface ChatCompletionChoice {
  index: number;
  message: {
    role: Role;
    content: string;
  };
  finish_reason: "stop" | "length" | "tool_calls" | null;
  tool_calls?: StructuredToolCall[];
}

export interface BillingUsage {
  provider: string;
  model_used: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  actual_cost_usd: number;
}

export interface ChatCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  billing?: BillingUsage;
  _intelligence?: ModelIntelligenceReport;
}

export interface ProviderCandidate {
  provider: "groq" | "openrouter" | "cloudflare" | "gemini" | "apinex" | "cerebras" | "mistral" | "deepseek" | string;
  model: string;
  apiKey: string;
  accountId?: string;
  preserveModel?: boolean;
}

export interface ModelDescriptor {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  description: string;
}
