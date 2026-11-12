import { z } from "zod";

export const TOOL_CALL_NAMES = [
  "schema_upsert_field",
  "schema_soft_delete_field",
  "crm_patch_custom_fields",
  "knowledge_upsert_claim",
  "policy_update_channel",
  "roleplay_learn_rule",
] as const;

export type ToolCallName = (typeof TOOL_CALL_NAMES)[number];

export const structuredToolCallSchema = z.object({
  id: z.string().min(1),
  name: z.enum(TOOL_CALL_NAMES),
  arguments: z.record(z.unknown()),
  requiresApproval: z.boolean().default(true),
  summaryAr: z.string().min(1),
});

export type StructuredToolCall = z.infer<typeof structuredToolCallSchema>;

export const extractedFactSchema = z.object({
  subjectType: z.enum(["company_profile", "product", "policy", "customer"]),
  subjectId: z.string().min(1),
  predicate: z.string().min(1),
  typedValue: z.string().min(1),
  confidence: z.number().min(0).max(1),
  evidenceSnippet: z.string().min(1),
});

export type ExtractedFact = z.infer<typeof extractedFactSchema>;

export const multimodalInputTypes = [
  "text",
  "csv",
  "excel",
  "pdf",
  "word",
  "image",
  "link",
  "audio",
  "video",
] as const;

export type MultimodalInputType = (typeof multimodalInputTypes)[number];

export const roleplayChannels = ["whatsapp", "instagram", "web_chat"] as const;
export type RoleplayChannel = (typeof roleplayChannels)[number];

export const customerPersonas = [
  "price_hesitant",
  "urgent",
  "warranty_seeker",
  "angry",
  "custom",
] as const;
export type CustomerPersona = (typeof customerPersonas)[number];

export interface GroundedFactInput {
  id?: string;
  subjectType?: string;
  predicate: string;
  typedValue: string;
  confidence?: number;
}

export interface MultimodalIntakeRequest {
  tenantId: string;
  inputType: MultimodalInputType;
  content?: string;
  sourceUrl?: string;
  fileName?: string;
  mimeType?: string;
  transcript?: string;
  mediaSummary?: string;
  model?: string;
  persistToMemory?: boolean;
  useDeterministicFallbackOnly?: boolean;
  metadata?: Record<string, unknown>;
}

export interface RoleplayTurnRequest {
  tenantId: string;
  sessionId?: string;
  channel: RoleplayChannel;
  customerPersona: CustomerPersona;
  customPersonaNote?: string;
  customerMessage: string;
  conversationHistory?: Array<{ role: "customer" | "employee"; content: string }>;
  groundedFacts?: GroundedFactInput[];
  learnedRules?: string[];
  companyName?: string;
  model?: string;
  useDeterministicFallbackOnly?: boolean;
}

export interface RoleplayFeedbackRequest {
  tenantId: string;
  sessionId?: string;
  channel: RoleplayChannel;
  customerPersona: CustomerPersona;
  customerMessage: string;
  previousReply: string;
  correctionFeedback: string;
  groundedFacts?: GroundedFactInput[];
  learnedRules?: string[];
  companyName?: string;
  model?: string;
  useDeterministicFallbackOnly?: boolean;
}
