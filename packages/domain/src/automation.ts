import { EVENT_CATALOG, PROVIDER_CATALOG, type Action, type AutomationBody, type Capability, type Provider } from "@exora/shared";

export type Ctx = Record<string, unknown>;
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

export function getPath(ctx: Ctx, path: string): unknown {
  let cur: unknown = ctx;
  for (const part of path.split(".")) { if (cur === null || typeof cur !== "object") return undefined; cur = Object.hasOwn(cur, part) ? (cur as Ctx)[part] : undefined; }
  return cur;
}
export const placeholders = (t: string) => [...t.matchAll(PLACEHOLDER)].map((m) => m[1]!);

/** A value that is missing stops the step. A customer must never get "Hello {{name}}" or a blank where a name belongs. */
export class MissingValue extends Error { constructor(readonly path: string) { super(`No value for {{${path}}}`); } }
export function renderTemplate(template: string, ctx: Ctx): string {
  return template.replace(PLACEHOLDER, (_m, path: string) => {
    const v = getPath(ctx, path);
    if (v === undefined || v === null || v === "") throw new MissingValue(path);
    return String(v);
  });
}

export interface Condition { field: string; op: "eq" | "neq" | "contains" | "gt" | "lt" | "exists"; value?: string | number }
export function holds(c: Condition, ctx: Ctx): boolean {
  const v = getPath(ctx, c.field);
  if (c.op === "exists") return v !== undefined && v !== null && v !== "";
  if (v === undefined || v === null) return c.op === "neq";
  switch (c.op) {
    case "eq": return String(v) === String(c.value);
    case "neq": return String(v) !== String(c.value);
    case "contains": return String(v).toLowerCase().includes(String(c.value ?? "").toLowerCase());
    case "gt": return Number(v) > Number(c.value);
    case "lt": return Number(v) < Number(c.value);
  }
}
export const matches = (conditions: Condition[], ctx: Ctx) => conditions.every((c) => holds(c, ctx));

const NEEDS: Record<Action["type"], Capability> = { send_message: "send_message", send_email: "send_message", post_page: "post_page", append_row: "append_row", call_webhook: "call_webhook" };
const fieldAllowed = (allowed: string[], path: string) => allowed.some((f) => f === path || (f.endsWith(".*") && path.startsWith(f.slice(0, -1))));

/**
 * Checks a definition before it is saved: every placeholder and condition field must exist for the chosen event,
 * and every step must point at a connection that can do it. `connections` maps id to provider.
 */
export function validateAutomation(def: AutomationBody, connections: Map<string, Provider>): string[] {
  const errors: string[] = [];
  const ev = EVENT_CATALOG.find((e) => e.topic === def.trigger.event);
  if (!ev) return ["Unknown event"];
  for (const c of def.trigger.conditions) if (!fieldAllowed(ev.fields, c.field)) errors.push(`Condition field "${c.field}" is not available for "${ev.label}"`);
  def.actions.forEach((a, i) => {
    // An email step names a saved template and an email account, not a connection; the API checks those against the database.
    if (a.type === "send_email") return;
    const n = i + 1, provider = connections.get(a.connectionId);
    if (!provider) { errors.push(`Step ${n}: that connection does not exist`); return; }
    if (!PROVIDER_CATALOG[provider].can.includes(NEEDS[a.type])) errors.push(`Step ${n}: ${PROVIDER_CATALOG[provider].name} cannot do "${a.type}"`);
    const texts = a.type === "send_message" ? [a.to, a.text, ...(a.subject ? [a.subject] : []), ...(a.replyTo ? [a.replyTo] : [])] : a.type === "post_page" ? [a.text] : a.type === "append_row" ? [a.spreadsheetId, a.tab, ...a.values] : [];
    for (const p of texts.flatMap(placeholders)) if (!fieldAllowed(ev.fields, p)) errors.push(`Step ${n}: {{${p}}} is not available for "${ev.label}"`);
    if (a.type === "send_message" && !a.to.trim() && provider !== "telegram_bot") errors.push(`Step ${n}: say who to send it to`);
    if (a.type === "send_message" && (a.subject || a.replyTo) && provider !== "gmail" && provider !== "email_smtp" && provider !== "outlook") errors.push(`Step ${n}: a subject and reply-to address only apply to email accounts`);
    if (a.type === "send_message" && a.replyTo && !placeholders(a.replyTo).length && !/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(a.replyTo)) errors.push(`Step ${n}: the reply-to address is not a valid email address`);
    if (a.type === "post_page" && PROVIDER_CATALOG[provider].can.includes("post_page") && provider === "instagram" && !a.imageUrl) errors.push(`Step ${n}: Instagram posts need an image`);
  });
  return errors;
}

/* ---------- Outbound webhooks: never let a customer-supplied URL reach our own network ---------- */

export function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (v.includes(":")) {
    if (v === "::1" || v === "::" || v.startsWith("fe80") || v.startsWith("fc") || v.startsWith("fd")) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateIp(mapped[1]!) : false;
  }
  const p = v.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p as [number, number, number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
/** Static checks on the URL text. The worker also checks the addresses the name resolves to. */
export function webhookUrlProblem(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return "Not a valid URL"; }
  if (u.protocol !== "https:") return "Use an https:// URL";
  if (u.username || u.password) return "Do not put a password in the URL";
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return "Local addresses are not allowed";
  if (/^[\d.]+$/.test(h) || h.includes(":")) return isPrivateIp(h) ? "Private addresses are not allowed" : null;
  return null;
}
