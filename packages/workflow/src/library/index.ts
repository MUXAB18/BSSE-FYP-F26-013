import { BUILTIN_AGENTS } from "../agents/catalog";
import type { GraphInput } from "../definition";
import type { DefinitionRegistry } from "../registry";
import { laidOut } from "../templates";
import { COMPLIANCE_TEMPLATES } from "./compliance";
import { DELIVERY_TEMPLATES } from "./delivery";
import { EVIDENCE_TEMPLATES } from "./evidence";
import { FINANCE_TEMPLATES } from "./finance";
import { ORDER_TEMPLATES } from "./orders";
import { PRODUCTION_TEMPLATES } from "./production";
import { REPORTING_TEMPLATES } from "./reporting";
import { LIBRARY_CATEGORIES, RISK_KINDS, type LibraryTemplate, type ParamValue, type RiskKind, type TemplateParam, type TemplateSummary } from "./types";

export * from "./types";

const ALL: LibraryTemplate[] = [...ORDER_TEMPLATES, ...PRODUCTION_TEMPLATES, ...EVIDENCE_TEMPLATES, ...DELIVERY_TEMPLATES, ...COMPLIANCE_TEMPLATES, ...FINANCE_TEMPLATES, ...REPORTING_TEMPLATES];
const order = (c: string) => LIBRARY_CATEGORIES.findIndex((x) => x.id === c);

/** The library, in category order, with every graph laid out on the canvas. */
export const LIBRARY_TEMPLATES: readonly LibraryTemplate[] = ALL.map((t) => ({ ...t, graph: laidOut(t.graph) })).sort((a, b) => order(a.category) - order(b.category));
export const libraryTemplate = (id: string) => LIBRARY_TEMPLATES.find((t) => t.id === id);
export const isLibraryId = (id: string) => id.startsWith("library:");

export function summarizeTemplate(t: LibraryTemplate): TemplateSummary {
  return { id: t.id, name: t.name, description: t.description, category: t.category, trigger: t.trigger, version: t.version, risks: t.risks, requiredParams: t.params.filter((p) => p.required).length, steps: t.graph.nodes.length };
}

// ---- settings --------------------------------------------------------------------------------------------------------------

export interface ConfigProblem { key: string; message: string }
export interface ConfigResult {
  /** A copy of the template's graph with the settings written in. The template itself is never changed. */
  graph: GraphInput;
  /** Settings the person typed that are not acceptable. */
  errors: ConfigProblem[];
  /** Required settings nobody gave. The graph is still returned, but it will not validate until they are filled in. */
  missing: string[];
  /** Every setting that was written into the graph, including defaults. */
  applied: string[];
}

type Coerced = { ok: true; value: ParamValue } | { ok: false; message: string };
const bad = (message: string): Coerced => ({ ok: false, message });
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Checks one setting by its type and turns it into the form the graph stores. */
export function coerceParam(p: TemplateParam, raw: unknown): Coerced {
  const options = p.options?.map((o) => o.value) ?? [];
  switch (p.type) {
    case "text": case "multiline": {
      if (typeof raw !== "string") return bad("Enter some text");
      const v = p.type === "multiline" ? raw.trim() : raw.trim().replace(/\s+/g, " ");
      if (!v) return bad("Enter some text");
      if (v.length > (p.max ?? 200)) return bad(`At most ${p.max ?? 200} characters`);
      if (CONTROL.test(v.replace(/\n/g, ""))) return bad("Remove the control characters");
      return { ok: true, value: v };
    }
    case "url": {
      if (typeof raw !== "string") return bad("Enter a web address");
      let u: URL;
      try { u = new URL(raw.trim()); } catch { return bad("That is not a web address"); }
      if (u.protocol !== "https:") return bad("The address must start with https://");
      if (u.username || u.password) return bad("Do not put a user name or password in the address");
      if (raw.trim().length > 500) return bad("At most 500 characters");
      return { ok: true, value: u.toString() };
    }
    case "integer": case "number": {
      const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
      if (typeof n !== "number" || !Number.isFinite(n)) return bad("Enter a number");
      if (p.type === "integer" && !Number.isInteger(n)) return bad("Enter a whole number");
      if (p.min !== undefined && n < p.min) return bad(`At least ${p.min}`);
      if (p.max !== undefined && n > p.max) return bad(`At most ${p.max}`);
      return { ok: true, value: n };
    }
    case "choice": {
      const v = typeof raw === "number" ? String(raw) : raw;
      if (typeof v !== "string" || !options.includes(v)) return bad(`Choose one of: ${options.join(", ")}`);
      return { ok: true, value: v };
    }
    case "multichoice": {
      if (!Array.isArray(raw) || raw.length === 0) return bad("Choose at least one");
      const v = [...new Set(raw.map(String))];
      const off = v.find((x) => !options.includes(x));
      return off ? bad(`"${off}" is not one of: ${options.join(", ")}`) : { ok: true, value: v };
    }
    case "time": return typeof raw === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw) ? { ok: true, value: raw } : bad("Use 24-hour time such as 09:30");
    case "weekday": {
      const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
      return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 6 ? { ok: true, value: n } : bad("Choose a day of the week");
    }
    case "uuid": return typeof raw === "string" && UUID.test(raw.trim()) ? { ok: true, value: raw.trim().toLowerCase() } : bad("Paste the id exactly as shown");
  }
}

/** The text an expression gets for a value: a number as itself, anything else as a quoted, escaped string (so a setting can never change the expression's shape). */
const literal = (v: unknown) => (typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

function setAt(root: Record<string, unknown>, path: string[], value: unknown) {
  let cur: Record<string, unknown> | unknown[] = root;
  path.forEach((seg, i) => {
    const key = Array.isArray(cur) ? Number(seg) : seg;
    if (i === path.length - 1) { (cur as Record<string | number, unknown>)[key] = value; return; }
    const next = (cur as Record<string | number, unknown>)[key];
    if (next && typeof next === "object") { cur = next as Record<string, unknown>; return; }
    const made: Record<string, unknown> | unknown[] = /^\d+$/.test(path[i + 1]!) ? [] : {};
    (cur as Record<string | number, unknown>)[key] = made;
    cur = made;
  });
}

/** Writes the person's settings (and the defaults for the rest) into a copy of the template's graph. */
export function applyConfig(t: LibraryTemplate, values: Record<string, unknown> = {}): ConfigResult {
  const graph = structuredClone(t.graph) as GraphInput;
  const errors: ConfigProblem[] = [], missing: string[] = [], applied: string[] = [];
  const known = new Set(t.params.map((p) => p.key));
  for (const k of Object.keys(values)) if (!known.has(k)) errors.push({ key: k, message: "This template has no such setting" });

  for (const p of t.params) {
    const given = values[p.key];
    const blank = given === undefined || given === null || given === "" || (Array.isArray(given) && given.length === 0);
    if (blank && p.default === undefined) { if (p.required) missing.push(p.key); continue; }
    const c = coerceParam(p, blank ? p.default : given);
    if (!c.ok) { errors.push({ key: p.key, message: c.message }); continue; }
    for (const target of p.targets) {
      const n = graph.nodes.find((x) => x.id === target.node) as { config?: Record<string, unknown>; inputs?: Record<string, string> } | undefined;
      if (!n) throw new Error(`Template ${t.id}: setting "${p.key}" points at a step "${target.node}" that does not exist`);
      let v: unknown = c.value;
      if (target.scale && typeof v === "number") v = v * target.scale;
      if (target.wrap === "array") v = [v];
      const [where, ...path] = target.at.split(".");
      if (where === "inputs") {
        const field = path.join(".");
        (n.inputs ??= {})[field] = target.template ? target.template.replaceAll("{{value}}", literal(c.value)) : literal(v);
      } else if (where === "config") {
        setAt((n.config ??= {}) as Record<string, unknown>, path, target.template ? target.template.replaceAll("{{value}}", literal(c.value)) : v);
      } else throw new Error(`Template ${t.id}: setting "${p.key}" has a target that starts with "${where}"`);
    }
    applied.push(p.key);
  }
  return { graph, errors, missing, applied };
}

// ---- what a template needs, asks and could do -----------------------------------------------------------------------------

/** Steps whose effect leaves Exora or changes a financial record. */
const RISKY_STEPS = new Set(["sialtrace.invoice.create_draft", "sialtrace.invoice.record_reminder"]);

export interface ApprovalStep { nodeId: string; name: string; role: string; waitHours: number; onTimeout: string }
export interface TemplateDetails {
  /** Permissions the steps need (the person installing needs them, and so does whoever publishes). */
  permissions: string[];
  install: string[]; test: string[]; publish: string[];
  approvalSteps: ApprovalStep[];
  /** What the graph itself would do, worked out from its steps (a template's declared risks must cover these). */
  derivedRisks: RiskKind[];
  /** Steps that act on the outside or on money and can be reached without a person's approval. Always empty for a library template. */
  unguarded: string[];
}

type AnyNode = { id: string; type: string; name?: string; enabled?: boolean; config?: Record<string, unknown>; inputs?: Record<string, string> };

export function derivedRisks(graph: GraphInput, defs: DefinitionRegistry): RiskKind[] {
  const out = new Set<RiskKind>();
  for (const n of graph.nodes as AnyNode[]) {
    if (n.type === "net.http_send") out.add("external_send");
    if (n.type === "sialtrace.invoice.create_draft") { out.add("financial_document"); out.add("business_record"); }
    if (n.type === "sialtrace.invoice.record_reminder") { out.add("financial_document"); out.add("business_record"); out.add("buyer_message"); }
    const d = defs.get(n.type);
    if (d && d.sideEffect === "external") out.add("external_send");
    if (n.type === "sialtrace.agent.request_run") {
      const id = /^"([a-z-]+)"$/.exec(n.inputs?.agentId ?? "")?.[1];
      const agent = BUILTIN_AGENTS.find((a) => a.id === id);
      if (agent?.audience === "buyer_facing") out.add("buyer_message");
      if (agent && agent.handoff.required === "always" && agent.handoff.kind !== "ai_buyer_message" && agent.handoff.kind !== "generated_report") out.add("business_record");
    }
  }
  return RISK_KINDS.filter((k) => out.has(k));
}

/** Steps that could act outside or on money, reachable from a trigger without going through an "approved" answer. */
export function unguardedSteps(graph: GraphInput, defs: DefinitionRegistry): string[] {
  const nodes = graph.nodes as AnyNode[];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const next = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (byId.get(e.from)?.type === "approval.human" && e.fromHandle === "approved") continue;
    (next.get(e.from) ?? next.set(e.from, []).get(e.from)!).push(e.to);
  }
  const seen = new Set<string>(), stack = nodes.filter((n) => n.type.startsWith("trigger.")).map((n) => n.id);
  stack.forEach((id) => seen.add(id));
  while (stack.length) for (const to of next.get(stack.pop()!) ?? []) if (!seen.has(to)) { seen.add(to); stack.push(to); }
  return nodes.filter((n) => seen.has(n.id) && !n.type.startsWith("trigger.") && (RISKY_STEPS.has(n.type) || defs.get(n.type)?.sideEffect === "external" || defs.get(n.type)?.requiresApproval)).map((n) => n.id);
}

export function describeTemplate(t: LibraryTemplate, defs: DefinitionRegistry): TemplateDetails {
  const nodes = t.graph.nodes as AnyNode[];
  const permissions = [...new Set(nodes.map((n) => defs.get(n.type)?.permission).filter((p): p is string => !!p))].sort();
  const approvalSteps = nodes.filter((n) => n.type === "approval.human").map((n): ApprovalStep => ({
    nodeId: n.id, name: n.name ?? n.id, role: String(n.config?.assigneeRole ?? "manager"),
    waitHours: Math.round(Number(n.config?.timeoutMs ?? 172_800_000) / 3_600_000), onTimeout: String(n.config?.onTimeout ?? "reject"),
  }));
  return {
    permissions, install: [...new Set(["workflows.write", ...permissions])].sort(), test: [...new Set(["workflows.run", ...permissions])].sort(), publish: [...new Set(["workflows.publish", ...permissions])].sort(),
    approvalSteps, derivedRisks: derivedRisks(t.graph, defs), unguarded: unguardedSteps(t.graph, defs),
  };
}
