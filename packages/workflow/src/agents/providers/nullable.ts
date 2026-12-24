import type { JsonSchema } from "../provider";

/**
 * Many models, asked to call a tool, fill every optional field and put `null` where they have nothing to say. A hosted server that checks the
 * call against the schema before we see it (Groq does) then refuses the whole call with "expected string, but got null". The fix has two halves:
 * tell the server that an optional field may be null (`allowNullOptionals`), then treat a null in an optional field as "not given" when the
 * call comes back (`dropNullOptionals`), so our own validation sees what a careful model would have sent.
 */
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A copy of the schema in which every optional property also accepts null. Required properties are left strictly as they were. */
export function allowNullOptionals(schema: JsonSchema): JsonSchema {
  const walk = (s: unknown): unknown => {
    if (Array.isArray(s)) return s.map(walk);
    if (!isObj(s)) return s;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s)) out[k] = k === "properties" && isObj(v) ? props(v, new Set(Array.isArray(s.required) ? (s.required as string[]) : [])) : walk(v);
    return out;
  };
  const props = (p: Record<string, unknown>, required: Set<string>) => {
    const out: Record<string, unknown> = {};
    for (const [name, sub] of Object.entries(p)) { const w = walk(sub); out[name] = required.has(name) ? w : nullable(w); }
    return out;
  };
  const nullable = (s: unknown): unknown => {
    if (!isObj(s)) return s;
    if (typeof s.type === "string") return { ...s, type: [s.type, "null"], ...(Array.isArray(s.enum) && !s.enum.includes(null) ? { enum: [...s.enum, null] } : {}) };
    if (Array.isArray(s.type)) return s.type.includes("null") ? s : { ...s, type: [...s.type, "null"], ...(Array.isArray(s.enum) && !s.enum.includes(null) ? { enum: [...s.enum, null] } : {}) };
    if (Array.isArray(s.anyOf)) return s.anyOf.some((x) => isObj(x) && x.type === "null") ? s : { ...s, anyOf: [...s.anyOf, { type: "null" }] };
    if (Array.isArray(s.oneOf)) return s.oneOf.some((x) => isObj(x) && x.type === "null") ? s : { ...s, oneOf: [...s.oneOf, { type: "null" }] };
    return s;
  };
  return walk(schema) as JsonSchema;
}

/** Removes null values from optional properties of a tool call's arguments. A required property is never touched: a null there is a real mistake to report. */
export function dropNullOptionals(args: unknown, schema: JsonSchema | undefined): unknown {
  if (!schema) return args;
  const walk = (a: unknown, s: unknown): unknown => {
    if (Array.isArray(a)) return isObj(s) && s.items ? a.map((x) => walk(x, s.items)) : a;
    if (!isObj(a) || !isObj(s) || !isObj(s.properties)) return a;
    const required = new Set(Array.isArray(s.required) ? (s.required as string[]) : []);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(a)) {
      if (v === null && !required.has(k) && k in s.properties) continue;
      out[k] = k in s.properties ? walk(v, (s.properties as Record<string, unknown>)[k]) : v;
    }
    return out;
  };
  return walk(args, schema);
}
