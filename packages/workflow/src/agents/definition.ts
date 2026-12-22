import { PERMISSIONS, type ApprovalKind } from "@exora/shared";
import { z } from "zod";
import { zodToJsonSchema } from "./json";
import { wireName, type ToolRegistry } from "./tools";

/**
 * What an agent is, as data (Chunk 12). The definitions of the thirteen built-in agents are in catalog.ts; a company cannot add
 * code, only configure what is here (model, lower limits, fewer tools, an approval requirement, extra notes).
 */
export const AGENT_ROLES = ["intake", "monitoring", "analysis", "communication", "compliance", "documentation", "reporting"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** Nothing an agent runs as may hold more than this. All reads: an agent never needs to change data, because what it produces is reviewed. */
export const AGENT_PERMISSION_CEILING = ["orders.read", "vendors.read", "payments.read", "reports.read"] as const;

export interface AgentLimits {
  /** The whole run, including waiting for the model. */
  maxExecutionMs: number;
  /** Calls to the model (each tool round and each repair is one). */
  maxModelCalls: number;
  maxToolCalls: number;
  maxInputBytes: number;
  /** A tool result longer than this is cut before the model sees it. */
  maxToolResultBytes: number;
  maxOutputTokens: number;
  /** How many times the model may be asked to fix an answer that failed validation. */
  maxRepairs: number;
}
/** Hard ceilings in code: no definition and no company setting can go above them. */
export const HARD_LIMITS: AgentLimits = { maxExecutionMs: 300_000, maxModelCalls: 20, maxToolCalls: 40, maxInputBytes: 64_000, maxToolResultBytes: 32_000, maxOutputTokens: 8_192, maxRepairs: 2 };
export const DEFAULT_LIMITS: AgentLimits = { maxExecutionMs: 120_000, maxModelCalls: 10, maxToolCalls: 12, maxInputBytes: 24_000, maxToolResultBytes: 12_000, maxOutputTokens: 2_048, maxRepairs: 1 };
/** A repeated identical tool call is answered once more from the first result; the next one stops the run. */
export const MAX_REPEATED_CALLS = 2;
/** Refused tool requests tolerated in one run before it is stopped. */
export const MAX_TOOL_VIOLATIONS = 2;

export interface ToolGrant {
  tool: string;
  /** Fields removed from this tool's result for this agent (a buyer-facing agent never sees who is doing the work). */
  omit?: string[];
}

export type Handoff =
  | { required: "always"; kind: ApprovalKind }
  /** `ifRequired`: the kind used when a company switches approval on for an agent that does not need it by default. */
  | { required: "never"; ifRequired: ApprovalKind };

export interface AgentDefinition<I = unknown, O = unknown> {
  id: string;
  name: string;
  description: string;
  role: AgentRole;
  /** "buyer_facing": what it writes may reach a buyer, so it needs approval, no vendor data and no internal notes. */
  audience: "internal" | "buyer_facing";
  instructions: string;
  model: { temperature: number; timeoutMs: number; maxOutputTokens: number };
  tools: ToolGrant[];
  /** The permissions this agent may use. A tool needing another one is not offered. Reads only (AGENT_PERMISSION_CEILING). */
  permissionScope: string[];
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  limits: AgentLimits;
  handoff: Handoff;
  /** Output fields where a number may be the model's own (a confidence). Every other number must come from the input or a tool. */
  numberExemptKeys: string[];
  /** False when a finished result needs nobody's attention (no changes found, nothing to remind). Default: always hand it over. */
  handoffWhen?(result: O): boolean;
  /** Words for the approval request and the run list. Pure, short, and no numbers of its own. */
  describe(result: O): { title: string; action: string; summary?: string };
  /** A valid input for the "test this agent" screen. */
  sampleInput: I;
}

/** Writes a definition with its input and output types checked, then erases them so the registry can hold all of them. */
export const defineAgent = <I, O>(d: AgentDefinition<I, O>): AgentDefinition => d as unknown as AgentDefinition;

/** Everything wrong with a definition, in words. Empty means valid. */
export function validateDefinition(d: AgentDefinition, tools: ToolRegistry): string[] {
  const bad: string[] = [];
  const need = (ok: boolean, msg: string) => { if (!ok) bad.push(msg); };
  need(/^[a-z][a-z0-9-]{2,40}$/.test(d.id), `id "${d.id}" must be lower-case words joined by hyphens`);
  need(d.name.trim().length >= 3 && d.name.length <= 60, "name must be 3-60 characters");
  need(d.description.length >= 20 && d.description.length <= 400, "description must be 20-400 characters");
  need(d.instructions.length >= 200 && d.instructions.length <= 6_000, "instructions must be 200-6000 characters");
  need((AGENT_ROLES as readonly string[]).includes(d.role), `unknown role "${d.role}"`);
  need(d.model.temperature >= 0 && d.model.temperature <= 1, "temperature must be between 0 and 1");
  need(d.model.timeoutMs >= 1_000 && d.model.timeoutMs <= HARD_LIMITS.maxExecutionMs, "model timeout is out of range");
  for (const [k, ceiling] of Object.entries(HARD_LIMITS) as [keyof AgentLimits, number][]) need(Number.isInteger(d.limits[k]) && d.limits[k] >= (k === "maxRepairs" ? 0 : 1) && d.limits[k] <= ceiling, `limit ${k} must be a whole number up to ${ceiling}`);
  need(d.model.maxOutputTokens >= 64 && d.model.maxOutputTokens <= d.limits.maxOutputTokens, "model output tokens exceed the agent's limit");
  need(d.limits.maxModelCalls >= d.limits.maxRepairs + 1, "maxModelCalls must leave room for one answer after the repairs");
  // Permission scope: real permissions, reads only.
  for (const p of d.permissionScope) {
    need((PERMISSIONS as readonly string[]).includes(p), `permission "${p}" does not exist`);
    need((AGENT_PERMISSION_CEILING as readonly string[]).includes(p), `permission "${p}" is more than an agent may hold (agents are read-only)`);
  }
  need(d.permissionScope.length > 0, "an agent needs at least one permission in its scope");
  // Tools: exist, are inside the scope, appear once, and respect the buyer-facing rules.
  const seen = new Set<string>();
  for (const g of d.tools) {
    const t = tools.get(g.tool);
    if (!t) { bad.push(`tool "${g.tool}" does not exist`); continue; }
    need(!seen.has(g.tool), `tool "${g.tool}" is granted twice`); seen.add(g.tool);
    need(t.permission === null || d.permissionScope.includes(t.permission), `tool "${g.tool}" needs ${t.permission}, which is outside this agent's permission scope`);
    for (const o of g.omit ?? []) need(t.sensitive.includes(o) || /^[A-Za-z][A-Za-z0-9]*$/.test(o), `omit "${o}" on ${g.tool} is not a field name`);
    if (d.audience === "buyer_facing") {
      need(!t.vendorData, `a buyer-facing agent may not hold ${g.tool}: it returns vendor data`);
      const missing = t.sensitive.filter((s) => !(g.omit ?? []).includes(s));
      need(!missing.length, `a buyer-facing agent must omit ${missing.join(", ")} from ${g.tool}`);
    }
  }
  need(new Set(d.tools.map((g) => wireName(g.tool))).size === d.tools.length, "two tools share a model-facing name");
  need(d.limits.maxToolCalls === 0 || d.tools.length > 0 || d.limits.maxToolCalls <= 1, "an agent with no tools cannot have a tool-call budget");
  // Approval: buyer-facing work is always reviewed; handoff kinds are real.
  if (d.audience === "buyer_facing") need(d.handoff.required === "always", "a buyer-facing agent must always hand its result to a person for approval");
  // The shapes: representable for a model, and the sample passes its own input check.
  try { zodToJsonSchema(d.output); } catch { bad.push("the output schema cannot be sent to a model"); }
  need(d.input.safeParse(d.sampleInput).success, "the sample input does not pass the agent's own input schema");
  need(!/ignore (all )?previous|system prompt/i.test(d.instructions), "instructions must not contain override phrases");
  return bad;
}

/** The set of agents this server knows. Registration validates, so a bad definition fails when the server starts, not when someone runs it. */
export class AgentRegistry {
  private readonly byId = new Map<string, AgentDefinition>();
  constructor(readonly tools: ToolRegistry, defs: AgentDefinition[] = []) { for (const d of defs) this.register(d); }
  register(d: AgentDefinition): this {
    if (this.byId.has(d.id)) throw new Error(`Agent "${d.id}" is registered twice`);
    const problems = validateDefinition(d, this.tools);
    if (problems.length) throw new Error(`Agent "${d.id}" is not valid: ${problems.join("; ")}`);
    this.byId.set(d.id, d); return this;
  }
  get(id: string) { return this.byId.get(id); }
  has(id: string) { return this.byId.has(id); }
  list() { return [...this.byId.values()]; }
}
