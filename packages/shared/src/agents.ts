import { z } from "zod";
import { pageQuery } from "./flow-api";
import type { ApprovalKind } from "./approvals";

/**
 * The agent framework's API shapes (Chunk 12, docs/AGENTS.md). The agents themselves are defined in code (packages/workflow/src/agents);
 * what a company chooses about them, and what a run looks like, is here.
 */
export const AGENT_STATUSES = ["inactive", "active", "paused"] as const;
export type AgentStatusName = (typeof AGENT_STATUSES)[number];
export const AGENT_RUN_STATUSES = ["queued", "running", "succeeded", "failed", "cancelled", "timed_out"] as const;
export type AgentRunStatusName = (typeof AGENT_RUN_STATUSES)[number];

const id = z.string().uuid();
const record = z.record(z.string().max(60), z.unknown()).refine((v) => JSON.stringify(v).length <= 64_000, "input is limited to 64,000 characters");

/** Only lowers: the service refuses a value above the agent's own limit. */
export const agentLimitsBody = z.object({
  maxExecutionMs: z.number().int().min(1_000).max(300_000), maxModelCalls: z.number().int().min(1).max(20), maxToolCalls: z.number().int().min(0).max(40),
  maxInputBytes: z.number().int().min(100).max(64_000), maxToolResultBytes: z.number().int().min(500).max(32_000), maxOutputTokens: z.number().int().min(64).max(8_192), maxRepairs: z.number().int().min(0).max(2),
}).partial().strict();

export const updateAgentConfigBody = z.object({
  /** A provider the operator switched on ("local", "openai_compat", "anthropic"); null goes back to the server's default. */
  provider: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/).nullable(),
  model: z.string().trim().min(1).max(120).nullable(),
  temperature: z.number().min(0).max(1).nullable(),
  maxOutputTokens: z.number().int().min(64).max(8_192).nullable(),
  timeoutMs: z.number().int().min(1_000).max(300_000).nullable(),
  limits: agentLimitsBody,
  /** Tool ids (`order.get`) switched off for this company. Only ever removes tools the agent is defined with. */
  disabledTools: z.array(z.string().regex(/^[a-z_]+\.[a-z_]+$/)).max(20),
  requireApproval: z.boolean(),
  extraInstructions: z.string().trim().max(2_000).nullable(),
}).partial().strict().refine((v) => Object.keys(v).length > 0, "Send at least one setting to change");

export const startAgentRunBody = z.object({ input: record.default({}), idempotencyKey: z.string().trim().min(8).max(100).optional() }).strict();
/** A test runs the agent for real against your data but never hands the result to anyone or raises an event. Omit input to use the agent's sample. */
export const testAgentBody = z.object({ input: record.optional() }).strict();
export const cancelAgentRunBody = z.object({ reason: z.string().trim().max(300).optional() }).strict();
export const agentRunListQuery = pageQuery.extend({ agentId: z.string().regex(/^[a-z][a-z0-9-]{2,40}$/).optional(), status: z.enum(AGENT_RUN_STATUSES).optional(), mode: z.enum(["live", "test"]).optional(), actorUserId: id.optional() }).strict();

export interface AgentToolDto { id: string; description: string; permission: string | null; omit: string[]; enabled: boolean; withheld: string | null }
export interface AgentConfigDto {
  status: AgentStatusName; provider: string | null; model: string | null; temperature: number | null; maxOutputTokens: number | null; timeoutMs: number | null;
  limits: Record<string, number>; disabledTools: string[]; requireApproval: boolean; extraInstructions: string | null; version: number; updatedAt: string | null;
}
export interface AgentReadinessDto {
  /** True when a run started now would reach a model. */
  ready: boolean;
  /** Plain words for what is missing, or null. */
  reason: string | null;
}
export interface AgentSummaryDto {
  id: string; name: string; description: string; role: string; audience: "internal" | "buyer_facing";
  status: AgentStatusName; provider: string | null; model: string | null;
  approval: { required: boolean; kind: ApprovalKind; alwaysRequired: boolean };
  toolCount: number; permissionScope: string[]; readiness: AgentReadinessDto;
  lastRun: { id: string; status: AgentRunStatusName; finishedAt: string | null } | null;
}
export interface AgentDetailDto extends AgentSummaryDto {
  instructions: string; tools: AgentToolDto[];
  config: AgentConfigDto;
  /** The definition's own limits, and what this company has them at. */
  limits: { definition: Record<string, number>; effective: Record<string, number>; hardCaps: Record<string, number> };
  inputSchema: Record<string, unknown>; outputSchema: Record<string, unknown>; sampleInput: unknown;
}
export interface AgentRunDto {
  id: string; agentId: string; agentName: string; mode: "live" | "test"; status: AgentRunStatusName; actorUserId: string; source: "api" | "workflow";
  input: unknown; result: unknown | null; error: { kind: string; message: string } | null; usage: Record<string, unknown>; effective: Record<string, unknown>;
  approval: { id: string; status: string; kind: ApprovalKind } | null;
  createdAt: string; startedAt: string | null; finishedAt: string | null; cancelRequested: boolean;
  steps?: AgentRunStepDto[];
}
export interface AgentRunStepDto { seq: number; kind: string; name: string; status: string; durationMs: number; detail: Record<string, unknown>; at: string }
export interface AiProviderDto {
  id: string; kind: "local" | "external"; label: string; defaultModel: string | null; isDefault: boolean;
  /** From the worker's last check. `unknown` means no check has been recorded recently (the worker may be stopped). */
  health: { status: "up" | "down" | "unknown"; latencyMs: number | null; models: string[]; error: { kind: string; message: string } | null; checkedAt: string | null };
}
export interface AgentHealthDto {
  providers: AiProviderDto[];
  /** Work waiting for, or being done by, a worker right now. */
  queue: { queued: number; running: number; oldestQueuedSeconds: number | null };
  agents: { id: string; name: string; status: AgentStatusName; ready: boolean; reason: string | null; last24h: Record<AgentRunStatusName, number> }[];
}
