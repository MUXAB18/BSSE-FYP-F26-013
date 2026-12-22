/**
 * Turns a node's config JSON Schema (made by the server from the same zod schema that validates it) into a list of form fields.
 * Anything the form cannot express as a plain control falls back to a JSON editor, so no config is ever unreachable.
 */
export type JsonSchema = { type?: string | string[]; properties?: Record<string, JsonSchema>; required?: string[]; enum?: unknown[]; items?: JsonSchema; additionalProperties?: boolean | JsonSchema;
  minimum?: number; maximum?: number; minLength?: number; maxLength?: number; pattern?: string; default?: unknown; description?: string; title?: string; anyOf?: JsonSchema[]; oneOf?: JsonSchema[] };

export type FieldKind =
  | { kind: "enum"; options: string[] }
  | { kind: "text"; maxLength?: number }
  | { kind: "number"; integer: boolean; min?: number; max?: number }
  | { kind: "boolean" }
  | { kind: "lines" }
  | { kind: "record" }
  | { kind: "json" };
export interface FormField { key: string; label: string; description?: string; required: boolean; control: FieldKind; default?: unknown }

const typeOf = (s: JsonSchema): string | undefined => (Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type);
export const humanize = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export function controlFor(s: JsonSchema): FieldKind {
  if (s.enum && s.enum.every((v) => typeof v === "string")) return { kind: "enum", options: s.enum as string[] };
  const t = typeOf(s);
  if (t === "string" && !s.anyOf && !s.oneOf) return { kind: "text", maxLength: s.maxLength };
  if (t === "integer" || t === "number") return { kind: "number", integer: t === "integer", min: s.minimum, max: s.maximum };
  if (t === "boolean") return { kind: "boolean" };
  if (t === "array" && s.items && typeOf(s.items) === "string" && !s.items.enum) return { kind: "lines" };
  if (t === "object" && s.additionalProperties && typeof s.additionalProperties === "object" && typeOf(s.additionalProperties) === "string" && !s.properties) return { kind: "record" };
  return { kind: "json" };
}

export function formFields(schema: JsonSchema | undefined | null): FormField[] {
  const props = schema?.properties ?? {}, req = new Set(schema?.required ?? []);
  return Object.entries(props).map(([key, s]) => ({ key, label: s.title ?? humanize(key), description: s.description, required: req.has(key), control: controlFor(s), default: s.default }));
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
/** Names of required fields that have no value yet. The server's validation stays the authority; this only helps while typing. */
export const missingRequired = (fields: FormField[], config: Record<string, unknown>): string[] => fields.filter((f) => f.required && isEmpty(config[f.key]) && f.default === undefined).map((f) => f.key);

/** Reads what the user typed back into the value a config stores. Returns undefined to remove the key. */
export function readValue(control: FieldKind, raw: string | boolean): { value?: unknown; error?: string } {
  switch (control.kind) {
    case "boolean": return { value: raw === true };
    case "enum": case "text": return raw === "" ? { value: undefined } : { value: String(raw) };
    case "number": {
      if (raw === "") return { value: undefined };
      const n = Number(raw);
      if (!Number.isFinite(n)) return { error: "Enter a number" };
      if (control.integer && !Number.isInteger(n)) return { error: "Enter a whole number" };
      if (control.min !== undefined && n < control.min) return { error: `At least ${control.min}` };
      if (control.max !== undefined && n > control.max) return { error: `At most ${control.max}` };
      return { value: n };
    }
    case "lines": { const lines = String(raw).split("\n").map((l) => l.trim()).filter(Boolean); return { value: lines.length ? lines : undefined }; }
    case "record": case "json": {
      if (String(raw).trim() === "") return { value: undefined };
      try { return { value: JSON.parse(String(raw)) }; } catch { return { error: "That is not valid JSON" }; }
    }
  }
}

/** The text a control shows for a stored value. */
export function showValue(control: FieldKind, value: unknown): string {
  if (value === undefined || value === null) return "";
  switch (control.kind) {
    case "lines": return Array.isArray(value) ? value.join("\n") : "";
    case "record": case "json": return JSON.stringify(value, null, 2);
    default: return String(value);
  }
}
