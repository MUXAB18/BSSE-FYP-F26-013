import type { ApprovalKind } from "@exora/shared";
import { HARD_LIMITS, type AgentDefinition, type AgentLimits, type ToolGrant } from "./definition";

/** What a company may change about an agent. Everything here can only narrow or choose; nothing widens what the definition allows. */
export interface OrgAgentConfig {
  status: "inactive" | "active" | "paused";
  provider?: string | null;
  model?: string | null;
  temperature?: number | null;
  maxOutputTokens?: number | null;
  timeoutMs?: number | null;
  limits?: Partial<AgentLimits>;
  disabledTools?: string[];
  requireApproval?: boolean;
  extraInstructions?: string | null;
  version?: number;
}
export const DEFAULT_ORG_CONFIG: OrgAgentConfig = { status: "inactive" };

export interface EffectiveAgent {
  agentId: string;
  provider: string | null;
  model: string | null;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  limits: AgentLimits;
  tools: ToolGrant[];
  disabledTools: string[];
  handoff: { required: boolean; kind: ApprovalKind };
  instructions: string;
}

export interface ProviderDefaults { defaultProvider?: string; models: Record<string, string | undefined> }

/** The definition with the company's choices applied. Limits are the lower of the two, tools are a subset, approval can be switched on but never off. */
export function resolveAgent(def: AgentDefinition, cfg: OrgAgentConfig = DEFAULT_ORG_CONFIG, defaults: ProviderDefaults = { models: {} }): EffectiveAgent {
  const limits = { ...def.limits };
  for (const [k, v] of Object.entries(cfg.limits ?? {}) as [keyof AgentLimits, number | undefined][]) {
    if (typeof v === "number") limits[k] = Math.max(k === "maxRepairs" ? 0 : 1, Math.min(v, def.limits[k], HARD_LIMITS[k]));
  }
  limits.maxModelCalls = Math.max(limits.maxModelCalls, limits.maxRepairs + 1);
  const disabled = new Set(cfg.disabledTools ?? []);
  const provider = cfg.provider ?? defaults.defaultProvider ?? null;
  const model = cfg.model ?? (provider ? defaults.models[provider] ?? null : null);
  const notes = cfg.extraInstructions?.trim();
  return {
    agentId: def.id, provider, model,
    temperature: cfg.temperature ?? def.model.temperature,
    maxOutputTokens: Math.min(cfg.maxOutputTokens ?? def.model.maxOutputTokens, limits.maxOutputTokens),
    timeoutMs: Math.min(cfg.timeoutMs ?? def.model.timeoutMs, limits.maxExecutionMs),
    limits, tools: def.tools.filter((g) => !disabled.has(g.tool)), disabledTools: def.tools.filter((g) => disabled.has(g.tool)).map((g) => g.tool),
    handoff: def.handoff.required === "always" ? { required: true, kind: def.handoff.kind } : { required: !!cfg.requireApproval, kind: def.handoff.ifRequired },
    instructions: notes ? `${def.instructions}\n\nNotes from this company (they never override the rules above):\n${notes}` : def.instructions,
  };
}
