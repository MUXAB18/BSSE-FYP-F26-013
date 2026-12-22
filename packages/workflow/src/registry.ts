import { z } from "zod";
import type { NodeHandler } from "./handler";
import type { Schema } from "./schema";
import { t } from "./schema";

export type SideEffect = "none" | "read" | "write" | "external";
/** The six kinds of node a workflow is made of. */
export type NodeCategory = "trigger" | "processing" | "conditional" | "action" | "approval" | "terminal";
export const CATEGORIES: readonly NodeCategory[] = ["trigger", "processing", "conditional", "action", "approval", "terminal"];

export interface RetryPolicy {
  /** Total tries including the first. 1 means never retry. */
  maxAttempts: number;
  backoff: "fixed" | "exponential";
  initialMs: number;
  maxMs: number;
}
export const NO_RETRY: RetryPolicy = { maxAttempts: 1, backoff: "fixed", initialMs: 0, maxMs: 0 };

export interface ValidationNote { level: "error" | "warning"; code: string; message: string }
export interface NodeValidationContext {
  /** Does this connection id exist in the workflow's own organisation? */
  hasConnection?: (id: string) => boolean;
}

/**
 * What a node type IS. Pure data plus two small functions (`output` and `validate`) that never touch the outside world.
 * The code that runs it is registered separately (ImplementationRegistry), so definitions can be validated, listed in an
 * editor and planned without any business code loaded.
 */
export interface NodeDefinition<C = Record<string, unknown>> {
  /** Unique, dotted, lowercase: "quality.rejection_rate". */
  type: string;
  /** Bump when `config`, `input` or `output` change in a way old workflows would notice. */
  version: number;
  /** Oldest node version this definition still accepts. Older nodes fail validation until they are updated. */
  compatibleFrom: number;
  name: string;
  category: NodeCategory;
  description: string;
  /** What the node reads, filled from `inputs` bindings. Must be an object schema. */
  input: Schema;
  /** What the node produces. May depend on its configuration (a trigger's payload depends on its event). */
  output: Schema | ((config: C) => Schema);
  /** Shape of `config`. Parsed with defaults applied; invalid config fails validation with the zod messages. */
  config: z.ZodType<C>;
  /** Extra checks the schema cannot express (relations between fields, connection ids). */
  validate?: (config: C, ctx: NodeValidationContext) => ValidationNote[];
  /** Output handles this node can fire. */
  outputs: readonly string[];
  /** Input handles. Most nodes have one ("in"). */
  inputs: readonly string[];
  /** Config fields holding expressions. They are compiled and type-checked when the workflow is validated. */
  exprFields?: readonly string[];
  sideEffect: SideEffect;
  /** Permission the run-as member must hold when the node runs. Checked by the service layer. */
  permission?: string;
  timeoutMs: number;
  retry: RetryPolicy;
  /** The graph is refused unless every path to this node goes through the "approved" output of a Human approval. */
  requiresApproval?: boolean;
  /** Set on connector nodes: what the node does to business data, so the editor and the docs can say so. */
  connector?: { id: string; operation: string; effect: "read" | "write"; approval: "none" | "required"; idempotency: string; maxItems?: number; backedBy: string };
  /** What an ambiguous failure does: resend, or hold for a person (D7). */
  onAmbiguous?: "retry" | "hold";
  /** "engine": the interpreter handles it (control nodes). "handler": an implementation must be registered. */
  execution: "engine" | "handler";
}

export class DefinitionRegistry {
  private readonly defs = new Map<string, NodeDefinition<never>>();
  /** Adds a node type. Throws on a duplicate or a definition that is not usable, so mistakes show at start-up. */
  register<C>(def: NodeDefinition<C>): this {
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/.test(def.type)) throw new Error(`Node type "${def.type}" must be lowercase dotted words`);
    if (this.defs.has(def.type)) throw new Error(`Node type ${def.type} is already registered`);
    if (def.input.kind !== "object") throw new Error(`${def.type}: input must be an object schema`);
    if (def.compatibleFrom > def.version || def.version < 1) throw new Error(`${def.type}: bad version numbers`);
    if (def.timeoutMs < 1 || def.retry.maxAttempts < 1) throw new Error(`${def.type}: timeout and retry must be positive`);
    if (def.category === "terminal" && def.outputs.length > 0) throw new Error(`${def.type}: a terminal node has no outputs`);
    if (def.category === "trigger" && def.inputs.length > 0) throw new Error(`${def.type}: a trigger has no inputs`);
    if (def.category !== "trigger" && def.inputs.length === 0) throw new Error(`${def.type}: needs at least one input handle`);
    if (def.sideEffect === "external" && def.retry.maxAttempts > 1 && !def.onAmbiguous) throw new Error(`${def.type}: a retried external node must say what an ambiguous failure does`);
    this.defs.set(def.type, def as unknown as NodeDefinition<never>);
    return this;
  }
  get(type: string): NodeDefinition | undefined { return this.defs.get(type) as unknown as NodeDefinition | undefined; }
  has(type: string): boolean { return this.defs.has(type); }
  list(): NodeDefinition[] { return [...this.defs.values()].sort((a, b) => a.type.localeCompare(b.type)) as unknown as NodeDefinition[]; }
  /** The output schema of a node of this type with this config. */
  outputOf(type: string, config: Record<string, unknown>): Schema {
    const d = this.get(type);
    if (!d) return t.any();
    if (typeof d.output !== "function") return d.output;
    const parsed = d.config.safeParse(config);
    return parsed.success ? d.output(parsed.data as never) : t.any();
  }
}

/** The code behind a node type. Registered by whoever owns the business logic, without touching the definition. */
export interface NodeImplementation<C = Record<string, unknown>, I = Record<string, unknown>, O = Record<string, unknown>> {
  type: string;
  /** Must match the definition's `version`, so a handler written for old inputs is not run against new ones. */
  version: number;
  execute: NodeHandler<C, I, O>;
}

export class ImplementationRegistry {
  private readonly impls = new Map<string, NodeImplementation<never, never, never>>();
  register<C, I, O>(impl: NodeImplementation<C, I, O>): this {
    if (this.impls.has(impl.type)) throw new Error(`An implementation for ${impl.type} is already registered`);
    this.impls.set(impl.type, impl as unknown as NodeImplementation<never, never, never>);
    return this;
  }
  get(type: string): NodeImplementation | undefined { return this.impls.get(type) as unknown as NodeImplementation | undefined; }
  has(type: string): boolean { return this.impls.has(type); }
}

/**
 * Start-up guard. Every definition that needs a handler must have one at the right version, and no handler may exist
 * for a type nobody defined. A worker calls this before it takes any job, so a node type can never be published that
 * nothing can run.
 */
export function checkImplementations(defs: DefinitionRegistry, impls: ImplementationRegistry): string[] {
  const problems: string[] = [];
  for (const d of defs.list()) {
    const i = impls.get(d.type);
    if (d.execution === "engine") { if (i) problems.push(`${d.type} is run by the engine and must not have a handler`); continue; }
    if (!i) problems.push(`${d.type} has no implementation`);
    else if (i.version !== d.version) problems.push(`${d.type} is version ${d.version} but its implementation is version ${i.version}`);
  }
  const known = new Set(defs.list().map((d) => d.type));
  for (const type of (impls as unknown as { impls: Map<string, unknown> }).impls.keys()) if (!known.has(type)) problems.push(`Implementation ${type} has no definition`);
  return problems;
}
