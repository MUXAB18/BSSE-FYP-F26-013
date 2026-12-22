import { z } from "zod";
import { PermanentError } from "../handler";
import { DefinitionRegistry, ImplementationRegistry, NO_RETRY, type NodeDefinition, type NodeImplementation } from "../registry";
import { t } from "../schema";

/**
 * Data nodes: pure functions over values a workflow already has (no database, no network), so they are safe in a rehearsal.
 * Each takes its data through an input binding (an expression) and its settings through config.
 */
const pure = { sideEffect: "none" as const, timeoutMs: 5_000, retry: NO_RETRY, execution: "handler" as const, version: 1, compatibleFrom: 1, category: "processing" as const, inputs: ["in"] as const };
const path = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){0,5}$/, "A field name, or dotted names such as buyer.country");

/** Reads `a.b.c` from a value, or undefined. */
export function getPath(value: unknown, p: string): unknown {
  let cur: unknown = value;
  for (const part of p.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}
const MAX_ITEMS = 5_000;

// ---- Map fields -------------------------------------------------------------------------------------------------------
export const MAP_FIELDS = "data.map_fields";
interface MapCfg { mapping: Record<string, string> }
const mapDef: NodeDefinition<MapCfg> = {
  ...pure, type: MAP_FIELDS, name: "Map fields", description: "Builds a new object by copying chosen fields from another one, under new names. Missing fields are left out.",
  input: t.object({ source: t.req(t.any(), "The object to read from") }), output: t.any(), outputs: ["default"],
  config: z.object({ mapping: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "New names use letters, digits and underscores"), path).refine((m) => Object.keys(m).length >= 1 && Object.keys(m).length <= 40, { message: "Map between 1 and 40 fields" }) }).strict(),
};
const mapImpl: NodeImplementation<MapCfg, { source: unknown }, Record<string, unknown>> = {
  type: MAP_FIELDS, version: 1,
  execute(_ctx, input, cfg) {
    const out: Record<string, unknown> = {};
    for (const [to, from] of Object.entries(cfg.mapping)) { const v = getPath(input.source, from); if (v !== undefined) out[to] = v; }
    return { output: out };
  },
};

// ---- Set fields -------------------------------------------------------------------------------------------------------
export const SET_FIELDS = "data.set_fields";
interface SetCfg { values: Record<string, string | number | boolean> }
const setDef: NodeDefinition<SetCfg> = {
  ...pure, type: SET_FIELDS, name: "Set values", description: "Builds an object from fixed values you type in (a language, a tone, a focus), optionally on top of fields copied from another object. Use it to give a later step the settings it needs.",
  input: t.object({ source: t.opt(t.any(), "An object to start from; the fixed values are added on top") }), output: t.any(), outputs: ["default"],
  config: z.object({ values: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Names use letters, digits and underscores"), z.union([z.string().max(500), z.number(), z.boolean()])).refine((m) => Object.keys(m).length >= 1 && Object.keys(m).length <= 40, { message: "Set between 1 and 40 values" }) }).strict(),
};
const setImpl: NodeImplementation<SetCfg, { source?: unknown }, Record<string, unknown>> = {
  type: SET_FIELDS, version: 1,
  execute(_ctx, input, cfg) {
    const base = input.source && typeof input.source === "object" && !Array.isArray(input.source) ? (input.source as Record<string, unknown>) : {};
    return { output: { ...base, ...cfg.values } };
  },
};

// ---- Filter -----------------------------------------------------------------------------------------------------------
export const FILTER = "data.filter";
const OPS = ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "exists", "missing", "older_than_hours"] as const;
const NEEDS_NUMBER = new Set<string>(["older_than_hours"]);
interface FilterCfg { field: string; op: (typeof OPS)[number]; value?: string | number | boolean }
const filterDef: NodeDefinition<FilterCfg> = {
  ...pure, type: FILTER, name: "Filter list", description: "Keeps the items of a list whose field passes a comparison. Besides equal, greater and so on: `missing` keeps items where the field is empty or absent, and `older_than_hours` keeps items whose date field is more than that many hours ago.",
  input: t.object({ items: t.req(t.array(t.any()), "The list to filter") }),
  output: t.object({ items: t.req(t.array(t.any())), count: t.req(t.number(), "How many items were kept") }), outputs: ["default"],
  config: z.object({ field: path, op: z.enum(OPS), value: z.union([z.string().max(200), z.number(), z.boolean()]).optional() }).strict(),
  validate: (c) => (c.op !== "exists" && c.op !== "missing" && c.value === undefined ? [{ level: "error", code: "needs_value", message: "This comparison needs a value to compare with" }]
    : NEEDS_NUMBER.has(c.op) && typeof c.value !== "number" ? [{ level: "error", code: "needs_number", message: "This comparison needs a number (hours)" }] : []),
};
const filterImpl: NodeImplementation<FilterCfg, { items: unknown[] }, { items: unknown[]; count: number }> = {
  type: FILTER, version: 1,
  execute(ctx, input, cfg) {
    if (!Array.isArray(input.items)) throw new PermanentError("items must be a list");
    if (input.items.length > MAX_ITEMS) throw new PermanentError(`At most ${MAX_ITEMS} items can be filtered at once`);
    const keep = input.items.filter((it) => {
      const v = getPath(it, cfg.field);
      switch (cfg.op) {
        case "exists": return v !== undefined && v !== null;
        case "missing": return v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
        case "older_than_hours": {
          if (typeof v !== "string" || typeof cfg.value !== "number") return false;
          const at = Date.parse(v);
          return Number.isFinite(at) && ((ctx.now ?? new Date()).getTime() - at) / 3_600_000 > cfg.value;
        }
        case "eq": return v === cfg.value;
        case "neq": return v !== cfg.value;
        case "contains": return typeof v === "string" ? v.includes(String(cfg.value)) : Array.isArray(v) && v.includes(cfg.value);
        default: {
          if (typeof v !== "number" || typeof cfg.value !== "number") return false;
          return cfg.op === "gt" ? v > cfg.value : cfg.op === "gte" ? v >= cfg.value : cfg.op === "lt" ? v < cfg.value : v <= cfg.value;
        }
      }
    });
    ctx.log("info", `Kept ${keep.length} of ${input.items.length} items`);
    return { output: { items: keep, count: keep.length } };
  },
};

// ---- Aggregate --------------------------------------------------------------------------------------------------------
export const AGGREGATE = "data.aggregate";
interface AggCfg { op: "count" | "sum" | "avg" | "min" | "max"; field?: string }
const aggDef: NodeDefinition<AggCfg> = {
  ...pure, type: AGGREGATE, name: "Aggregate", description: "Counts a list, or adds up, averages or finds the smallest or largest of a number field in it.",
  input: t.object({ items: t.req(t.array(t.any()), "The list to summarise") }),
  output: t.object({ value: t.req(t.number(), "The result"), count: t.req(t.number(), "How many items had a number to use") }), outputs: ["default"],
  config: z.object({ op: z.enum(["count", "sum", "avg", "min", "max"]), field: path.optional() }).strict(),
  validate: (c) => (c.op !== "count" && !c.field ? [{ level: "error", code: "needs_field", message: "Say which number field to use" }] : []),
};
const aggImpl: NodeImplementation<AggCfg, { items: unknown[] }, { value: number; count: number }> = {
  type: AGGREGATE, version: 1,
  execute(_ctx, input, cfg) {
    if (!Array.isArray(input.items)) throw new PermanentError("items must be a list");
    if (input.items.length > MAX_ITEMS) throw new PermanentError(`At most ${MAX_ITEMS} items can be aggregated at once`);
    if (cfg.op === "count") return { output: { value: input.items.length, count: input.items.length } };
    const nums = input.items.map((it) => getPath(it, cfg.field!)).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (nums.length === 0) { if (cfg.op === "sum") return { output: { value: 0, count: 0 } }; throw new PermanentError(`No item has a number in "${cfg.field}"`); }
    const sum = nums.reduce((a, b) => a + b, 0);
    const value = cfg.op === "sum" ? sum : cfg.op === "avg" ? Math.round((sum / nums.length) * 1e6) / 1e6 : cfg.op === "min" ? Math.min(...nums) : Math.max(...nums);
    return { output: { value, count: nums.length } };
  },
};

// ---- Validate ---------------------------------------------------------------------------------------------------------
export const VALIDATE = "data.validate";
interface ValCfg { required: string[] }
const valDef: NodeDefinition<ValCfg> = {
  ...pure, type: VALIDATE, name: "Check required fields", description: "Sends the run down `valid` when every listed field is present and not empty, otherwise down `invalid` with the missing names.",
  input: t.object({ data: t.req(t.any(), "The object to check") }), output: t.object({ missing: t.req(t.array(t.string()), "Names of the fields that are absent or empty") }),
  outputs: ["valid", "invalid"], config: z.object({ required: z.array(path).min(1).max(30) }).strict(),
};
const valImpl: NodeImplementation<ValCfg, { data: unknown }, { missing: string[] }> = {
  type: VALIDATE, version: 1,
  execute(_ctx, input, cfg) {
    const missing = cfg.required.filter((p) => { const v = getPath(input.data, p); return v === undefined || v === null || (typeof v === "string" && v.trim() === ""); });
    return { output: { missing }, port: missing.length ? "invalid" : "valid" };
  },
};

export function registerDataNodes(defs: DefinitionRegistry, impls: ImplementationRegistry): void {
  defs.register(mapDef).register(setDef).register(filterDef).register(aggDef).register(valDef);
  impls.register(mapImpl).register(setImpl).register(filterImpl).register(aggImpl).register(valImpl);
}
