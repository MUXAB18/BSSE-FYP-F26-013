import { z } from "zod";
import type { NodeContext } from "../handler";
import { connectorOperations } from "../connectors/operations";
import { PortError, type BusinessPorts, type ConnectorOperation } from "../connectors/types";
import type { Schema } from "../schema";
import { schemaToJsonSchema } from "./json";
import type { JsonSchema } from "./provider";

/**
 * The only way an agent touches business data (Chunk 12). A tool is a read: it validates what the model sent, is told which company it
 * runs in by the framework (never by the model), calls an existing service port, and returns only the fields its output schema declares.
 * Agents have no tool that writes. What an agent wants changed leaves as its result, and a person approves it in the approval center.
 */
export interface ToolCall {
  /** Set by the framework from the run. A model cannot name another company: unknown arguments are refused. */
  orgId: string;
  actorUserId: string;
  args: Record<string, unknown>;
  now: Date;
  signal: AbortSignal;
  ports: BusinessPorts;
}

export interface AgentTool {
  /** `<area>.<verb>`, e.g. `order.get`. Models see `order_get` (providers allow only letters, digits, _ and -). */
  id: string;
  description: string;
  /** The permission the person the agent runs as must hold. null: no business data (the clock). */
  permission: string | null;
  /** Always "read". The type is here so a future change that adds a write tool has to say so out loud, and a test refuses it. */
  effect: "read";
  parameters: JsonSchema;
  /** The allow-list of what comes back. Anything else a service returned is dropped before the model sees it. */
  output: Schema;
  /** Fields that name vendors or their workers, or carry internal notes. A buyer-facing agent must omit every one of them. */
  sensitive: string[];
  /** Tools that return vendor data at all; a buyer-facing agent may not hold them. */
  vendorData: boolean;
  timeoutMs: number;
  parse(args: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string };
  run(call: ToolCall): Promise<unknown>;
}

export const wireName = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "_");

/** What the model is told when a tool did not work. Never a stack trace, a SQL error or another company's anything. */
export class ToolFailure extends Error { constructor(message: string) { super(message); this.name = "ToolFailure"; } }

export class ToolRegistry {
  private readonly byId = new Map<string, AgentTool>();
  register(tool: AgentTool): this {
    if (this.byId.has(tool.id)) throw new Error(`Tool "${tool.id}" is registered twice`);
    if ((tool.effect as string) !== "read") throw new Error(`Tool "${tool.id}" is not a read. Agents cannot hold tools that change data`);
    if ([...this.byId.values()].some((t) => wireName(t.id) === wireName(tool.id))) throw new Error(`Tool "${tool.id}" has the same model-facing name as another tool`);
    this.byId.set(tool.id, tool); return this;
  }
  get(id: string) { return this.byId.get(id); }
  list() { return [...this.byId.values()]; }
  has(id: string) { return this.byId.has(id); }
}

// ---- projecting what a service returned onto what the tool promised -----------------------------------------------------------

export type Projection = { ok: true; value: unknown } | { ok: false; error: string };
/** Keeps exactly the declared fields, checks their types, and refuses a result that does not fit. */
export function projectBySchema(schema: Schema, value: unknown, path = "result"): Projection {
  switch (schema.kind) {
    case "any": return { ok: true, value };
    case "string": case "datetime": return typeof value === "string" ? { ok: true, value } : { ok: false, error: `${path} should be text` };
    case "number": return typeof value === "number" && Number.isFinite(value) ? { ok: true, value } : { ok: false, error: `${path} should be a number` };
    case "boolean": return typeof value === "boolean" ? { ok: true, value } : { ok: false, error: `${path} should be true or false` };
    case "array": {
      if (!Array.isArray(value)) return { ok: false, error: `${path} should be a list` };
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i++) { const r = projectBySchema(schema.items, value[i], `${path}[${i}]`); if (!r.ok) return r; out.push(r.value); }
      return { ok: true, value: out };
    }
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: `${path} should be an object` };
      const src = value as Record<string, unknown>; const out: Record<string, unknown> = {};
      for (const [k, f] of Object.entries(schema.fields)) {
        const v = src[k];
        if (v === undefined || v === null) { if (f.required) return { ok: false, error: `${path}.${k} is missing` }; continue; }
        const r = projectBySchema(f.schema, v, `${path}.${k}`); if (!r.ok) return r; out[k] = r.value;
      }
      return { ok: true, value: out };
    }
  }
}

/** Removes the named keys at any depth. */
export function omitKeys(value: unknown, keys: ReadonlySet<string>): unknown {
  if (!keys.size) return value;
  if (Array.isArray(value)) return value.map((v) => omitKeys(v, keys));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([k]) => !keys.has(k)).map(([k, v]) => [k, omitKeys(v, keys)]));
  return value;
}

// ---- tools built from the existing connector operations -------------------------------------------------------------------------

const STAGE_SENSITIVE = ["assigneeType", "assigneeName"];
const SENSITIVE: Record<string, string[]> = {
  "production.progress": STAGE_SENSITIVE, "production.outstanding_work": STAGE_SENSITIVE,
  "order.get": ["notes"], "order.list": ["notes"], "invoice.list": ["receipts"], "invoice.get": ["receipts"],
};
const VENDOR_TOOLS = new Set(["vendor.get", "vendor.assigned_jobs"]);

/** A stand-in for the workflow context that reads never use. Touching it is a bug, so it says so. */
const NO_CONTEXT = new Proxy({}, { get(_t, p) { throw new Error(`Agent tools have no workflow context (asked for ${String(p)})`); } }) as NodeContext;

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ");

export function toolFromOperation(op: ConnectorOperation): AgentTool {
  const fields = op.input.kind === "object" ? Object.keys(op.input.fields) : [];
  const config = (op.config as z.ZodType).parse({});
  return {
    id: op.id, description: `${op.description} (${op.name}.)`, permission: op.permission, effect: "read",
    parameters: schemaToJsonSchema(op.input), output: op.output, sensitive: SENSITIVE[op.id] ?? [], vendorData: VENDOR_TOOLS.has(op.id), timeoutMs: op.limits.timeoutMs,
    parse(raw) {
      const args: unknown = raw === undefined || raw === null ? {} : raw;
      if (typeof args !== "object" || args === null || Array.isArray(args)) return { ok: false, error: "The arguments must be an object" };
      const unknown = Object.keys(args).filter((k) => !fields.includes(k));
      if (unknown.length) return { ok: false, error: `Unknown argument${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. ${fields.length ? `This tool takes: ${fields.join(", ")}.` : "This tool takes no arguments."}` };
      const r = (op.inputCheck as z.ZodType<Record<string, unknown>>).safeParse(args);
      return r.success ? { ok: true, value: r.data } : { ok: false, error: issues(r.error) };
    },
    async run(call) {
      try { return await op.run({ ctx: NO_CONTEXT, orgId: call.orgId, input: call.args as never, config: config as never, ports: call.ports }); }
      catch (e) {
        if (e instanceof PortError) throw new ToolFailure(e.kind === "not_found" ? "Not found" : e.kind === "unavailable" ? "The service is temporarily unavailable" : e.message);
        throw e;
      }
    },
  };
}

/** The clock. Agents must not guess today's date, and a number from the clock is a number they were given. */
export const timeTool: AgentTool = {
  id: "time.now", description: "The current date and time (UTC) and today's date. Use this instead of guessing the date.", permission: null, effect: "read",
  parameters: { type: "object", properties: {}, additionalProperties: false }, output: { kind: "object", fields: { now: { schema: { kind: "string" }, required: true }, today: { schema: { kind: "string" }, required: true } } },
  sensitive: [], vendorData: false, timeoutMs: 1_000,
  parse: (args) => (args !== null && typeof args === "object" && !Array.isArray(args) && Object.keys(args as object).length ? { ok: false, error: "This tool takes no arguments." } : { ok: true, value: {} }),
  async run(call) { return { now: call.now.toISOString(), today: call.now.toISOString().slice(0, 10) }; },
};

/** Every read operation of the business connectors, plus the clock. Writes are not tools. */
export function createToolRegistry(): ToolRegistry {
  const r = new ToolRegistry();
  // The agents connector is how a workflow starts and reads agents. An agent must never read other agents' runs or have any way to start one (no recursion, no results passed around outside their review).
  for (const { connector, op } of connectorOperations()) if (op.effect === "read" && connector !== "agents") r.register(toolFromOperation(op));
  return r.register(timeTool);
}
