/**
 * A small type system for node inputs and outputs. It is deliberately not zod: the validator has to ask
 * "is what node A produces good enough for what node B needs?" at design time, without running anything,
 * and zod schemas cannot be compared with each other.
 *
 * `datetime` is an ISO-8601 UTC string at run time; `any` means "not known until it runs" and matches everything.
 */
export type Schema =
  | { kind: "string" | "number" | "boolean" | "datetime" | "any" }
  | { kind: "array"; items: Schema }
  | { kind: "object"; fields: Record<string, Field> };
export interface Field { schema: Schema; required: boolean; description?: string }

const f = (schema: Schema, required = true, description?: string): Field => ({ schema, required, ...(description ? { description } : {}) });
export const t = {
  string: (): Schema => ({ kind: "string" }),
  number: (): Schema => ({ kind: "number" }),
  boolean: (): Schema => ({ kind: "boolean" }),
  datetime: (): Schema => ({ kind: "datetime" }),
  any: (): Schema => ({ kind: "any" }),
  array: (items: Schema): Schema => ({ kind: "array", items }),
  object: (fields: Record<string, Field>): Schema => ({ kind: "object", fields }),
  /** Required field. */ req: (schema: Schema, description?: string): Field => f(schema, true, description),
  /** Optional field. */ opt: (schema: Schema, description?: string): Field => f(schema, false, description),
};
export const EMPTY_OBJECT: Schema = t.object({});

export function describe(s: Schema): string {
  if (s.kind === "array") return `${describe(s.items)}[]`;
  if (s.kind === "object") return `{ ${Object.entries(s.fields).map(([k, v]) => `${k}${v.required ? "" : "?"}: ${describe(v.schema)}`).join(", ")} }`;
  return s.kind;
}

/** Why `from` cannot be used where `to` is expected, or null when it can. `any` on either side always fits. */
export function incompatible(from: Schema, to: Schema, path = ""): string | null {
  if (from.kind === "any" || to.kind === "any") return null;
  if (from.kind === "datetime" && to.kind === "string") return null;          // a datetime is text at run time
  if (from.kind !== to.kind) return `${path || "value"} is ${describe(from)} but ${describe(to)} is needed`;
  if (from.kind === "array" && to.kind === "array") return incompatible(from.items, to.items, `${path || "value"}[]`);
  if (from.kind === "object" && to.kind === "object") {
    for (const [k, need] of Object.entries(to.fields)) {
      const have = from.fields[k];
      if (!have) { if (need.required) return `${path || "value"} is missing "${k}"`; continue; }
      if (need.required && !have.required) return `${path ? path + "." : ""}${k} may be missing but is required`;
      const r = incompatible(have.schema, need.schema, `${path ? path + "." : ""}${k}`);
      if (r) return r;
    }
  }
  return null;
}

/** Looks a dotted path up in a schema. Returns undefined when the path cannot exist, "any" when it cannot be known. */
export function lookup(s: Schema, parts: readonly (string | number)[]): { schema: Schema; optional: boolean } | undefined {
  let cur: Schema = s, optional = false;
  for (const p of parts) {
    if (cur.kind === "any") return { schema: cur, optional: true };
    if (cur.kind === "object" && typeof p === "string") {
      const fld: Field | undefined = cur.fields[p];
      if (!fld) return undefined;
      cur = fld.schema; optional ||= !fld.required;
    } else if (cur.kind === "array" && typeof p === "number") { cur = cur.items; optional = true; }
    else return undefined;
  }
  return { schema: cur, optional };
}

/** Fields that exist, with the same kind, in every schema (what a workflow with several triggers can rely on). */
export function commonObject(all: Schema[]): Schema {
  if (all.length === 0) return EMPTY_OBJECT;
  const objs = all.filter((s): s is Extract<Schema, { kind: "object" }> => s.kind === "object");
  if (objs.length !== all.length) return t.any();
  const fields: Record<string, Field> = {};
  for (const [k, fld] of Object.entries(objs[0].fields)) {
    if (objs.every((o) => o.fields[k] && o.fields[k].schema.kind === fld.schema.kind)) fields[k] = { schema: fld.schema, required: objs.every((o) => o.fields[k].required) };
  }
  return t.object(fields);
}

/**
 * Run-time check of a real value against a schema: the second half of type safety. `incompatible` proves at design time
 * that connections fit; this proves at run time that what a handler returned (or what a trigger delivered) is what
 * its definition promised. Returns readable problems, empty when the value conforms. Extra object fields are allowed.
 */
export function conforms(schema: Schema, value: unknown, path = "value"): string[] {
  if (schema.kind === "any") return [];
  if (value === null || value === undefined) return [`${path} is missing`];
  switch (schema.kind) {
    case "string": return typeof value === "string" ? [] : [`${path} must be text`];
    case "number": return typeof value === "number" && Number.isFinite(value) ? [] : [`${path} must be a number`];
    case "boolean": return typeof value === "boolean" ? [] : [`${path} must be true or false`];
    case "datetime": return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value) && !Number.isNaN(Date.parse(value)) ? [] : [`${path} must be a date`];
    case "array": return Array.isArray(value) ? value.flatMap((v, i) => conforms(schema.items, v, `${path}[${i}]`)) : [`${path} must be a list`];
    case "object": {
      if (typeof value !== "object" || Array.isArray(value)) return [`${path} must be an object`];
      const o = value as Record<string, unknown>, problems: string[] = [];
      for (const [k, f] of Object.entries(schema.fields)) {
        if (o[k] === undefined || o[k] === null) { if (f.required) problems.push(`${path}.${k} is missing`); continue; }
        problems.push(...conforms(f.schema, o[k], `${path}.${k}`));
      }
      return problems;
    }
  }
}
