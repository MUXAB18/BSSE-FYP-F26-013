import { z } from "zod";
import type { Schema } from "../schema";
import type { JsonSchema } from "./provider";

/** The editor-facing node schema as JSON Schema, for a model's tool definition. Descriptions are kept: they are the model's only documentation. */
export function schemaToJsonSchema(s: Schema, description?: string): JsonSchema {
  const withDesc = (j: JsonSchema): JsonSchema => (description ? { ...j, description } : j);
  switch (s.kind) {
    case "string": return withDesc({ type: "string" });
    case "datetime": return withDesc({ type: "string", description: description ?? "ISO-8601 date and time" });
    case "number": return withDesc({ type: "number" });
    case "boolean": return withDesc({ type: "boolean" });
    case "any": return withDesc({});
    case "array": return withDesc({ type: "array", items: schemaToJsonSchema(s.items) });
    case "object": {
      const properties: Record<string, JsonSchema> = {}; const required: string[] = [];
      for (const [k, f] of Object.entries(s.fields)) { properties[k] = schemaToJsonSchema(f.schema, f.description); if (f.required) required.push(k); }
      return withDesc({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
    }
  }
}

/** A zod schema as JSON Schema (the shape we ask a model to produce). Refinements are not representable and are skipped; the runner still runs them. */
export function zodToJsonSchema(z0: z.ZodType): JsonSchema {
  const j = z.toJSONSchema(z0, { io: "output", unrepresentable: "any", target: "draft-7" }) as JsonSchema;
  delete j.$schema;
  return j;
}

export const byteLength = (v: unknown) => Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v) ?? "", "utf8");

/** Stable text for a JSON value (keys sorted), used to spot a model repeating itself. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** Shortens a JSON value for the execution record: strings are cut, long arrays are trimmed, the whole is capped. Never throws. */
export function summarize(v: unknown, maxBytes = 2_000): unknown {
  const cut = (x: unknown, depth: number): unknown => {
    if (typeof x === "string") return x.length > 300 ? `${x.slice(0, 300)}… (${x.length} characters)` : x;
    if (Array.isArray(x)) return depth > 4 ? `[${x.length} items]` : [...x.slice(0, 8).map((i) => cut(i, depth + 1)), ...(x.length > 8 ? [`… ${x.length - 8} more`] : [])];
    if (x && typeof x === "object") return depth > 4 ? "{…}" : Object.fromEntries(Object.entries(x).slice(0, 40).map(([k, val]) => [k, cut(val, depth + 1)]));
    return x;
  };
  try {
    const c = cut(v, 0);
    return byteLength(c) > maxBytes ? { truncated: true, preview: JSON.stringify(c).slice(0, maxBytes) } : c;
  } catch { return { unreadable: true }; }
}
