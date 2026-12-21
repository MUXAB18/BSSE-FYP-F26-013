import { z } from "zod";

export type SideEffect = "none" | "read" | "write" | "external";
export type NodeCategory = "control" | "data" | "ai" | "verify" | "action" | "approval";

/**
 * What a node type is. The registry holds only the contract (config shape, ports, safety class). The code that
 * actually runs a node lives in the worker, so this package stays free of I/O and can be tested on its own.
 */
export interface NodeSpec {
  type: string;
  label: string;
  category: NodeCategory;
  configSchema: z.ZodType;
  /** Output ports a node may complete on. "default" is used when a node names none. "on_error" is always allowed. */
  ports: readonly string[];
  sideEffect: SideEffect;
  /** Permission the run-as member must hold when the node runs (checked by the service layer, not here). */
  permission?: string;
  /** Config fields that hold expressions. They are compiled when the workflow is validated. */
  exprFields?: readonly string[];
  timeoutMs: number;
  maxAttempts: number;
  /** When an external call may or may not have happened (a timeout after the request): resend or hold for a person (D7). */
  onAmbiguous?: "retry" | "hold";
}

export class Registry {
  private readonly specs = new Map<string, NodeSpec>();
  register(spec: NodeSpec): this {
    if (this.specs.has(spec.type)) throw new Error(`Node type ${spec.type} is already registered`);
    this.specs.set(spec.type, spec);
    return this;
  }
  get(type: string): NodeSpec | undefined { return this.specs.get(type); }
  has(type: string): boolean { return this.specs.has(type); }
  list(): NodeSpec[] { return [...this.specs.values()].sort((a, b) => a.type.localeCompare(b.type)); }
}

export const TRIGGER_TYPE = "trigger";
export const BRANCH_TYPE = "control.branch";
export const JOIN_TYPE = "control.join";

export const joinConfig = z.object({ mode: z.enum(["all", "any", "n_of"]).default("all"), n: z.number().int().min(1).max(100).optional() }).strict()
  .refine((c) => c.mode !== "n_of" || c.n !== undefined, { message: "n_of needs n" });

/** The control nodes the interpreter itself understands. Business nodes are added by the worker. */
export function controlSpecs(): NodeSpec[] {
  const base = { category: "control" as const, sideEffect: "none" as const, timeoutMs: 5_000, maxAttempts: 1 };
  return [
    { ...base, type: TRIGGER_TYPE, label: "Trigger", ports: ["default"], configSchema: z.object({}).passthrough() },
    { ...base, type: BRANCH_TYPE, label: "If / else", ports: ["true", "false"], configSchema: z.object({ expr: z.string().min(1).max(500) }).strict(), exprFields: ["expr"] },
    { ...base, type: JOIN_TYPE, label: "Join", ports: ["default"], configSchema: joinConfig },
    { ...base, type: "control.wait", label: "Wait", ports: ["default"], configSchema: z.object({ ms: z.number().int().min(1000).max(30 * 24 * 3600_000) }).strict() },
    { ...base, type: "control.end", label: "End", ports: [], configSchema: z.object({}).strict() },
    {
      ...base, type: "approval", label: "Human approval", category: "approval", ports: ["approved", "rejected", "timeout"],
      configSchema: z.object({
        assigneeRole: z.enum(["owner", "manager", "supervisor"]).default("manager"),
        timeoutMs: z.number().int().min(60_000).max(30 * 24 * 3600_000).default(48 * 3600_000),
        // D8: auto_approve is never allowed for money or compliance nodes. The worker enforces that; validation refuses it here.
        onTimeout: z.enum(["reject", "escalate"]).default("reject"),
      }).strict(),
      maxAttempts: 1, timeoutMs: 30 * 24 * 3600_000,
    },
  ];
}

export function defaultRegistry(): Registry {
  const r = new Registry();
  controlSpecs().forEach((s) => r.register(s));
  return r;
}
