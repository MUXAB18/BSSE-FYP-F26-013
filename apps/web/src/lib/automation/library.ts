/**
 * The template library as the console sees it (GET /v1/workflow-templates → `library`, GET /v1/workflow-templates/library:…, POST …/install).
 * Mirrors @exora/workflow's library. The checks here only save a round trip: the server checks every setting again and its answer is the one that counts.
 */
export type RiskKind = "buyer_message" | "business_record" | "financial_document" | "external_send";
export type ParamType = "text" | "multiline" | "url" | "integer" | "number" | "choice" | "multichoice" | "time" | "weekday" | "uuid";
export type ParamValue = string | number | string[];
export interface LibraryParam {
  key: string; label: string; help: string; type: ParamType; required: boolean; default?: ParamValue;
  options?: { value: string; label: string }[]; min?: number; max?: number; sample: ParamValue;
}
export interface LibraryCategory { id: string; name: string; blurb: string }
export interface LibrarySummary {
  id: string; name: string; description: string; category: string; source: "library"; version: number;
  trigger: { kind: "event" | "schedule" | "webhook" | "manual"; summary: string }; risks: RiskKind[]; requiredParams: number; steps: number;
}
export interface ApprovalStepInfo { nodeId: string; name: string; role: string; waitHours: number; onTimeout: string }
export interface LibraryDetail {
  id: string; name: string; description: string; category: string; source: "library"; version: number;
  trigger: LibrarySummary["trigger"]; risks: { kind: RiskKind; label: string }[]; params: LibraryParam[];
  approvals: string[]; approvalSteps: ApprovalStepInfo[]; failureHandling: string[]; documentation: string;
  permissions: { steps: string[]; install: string[]; test: string[]; publish: string[] };
  testPayload: Record<string, unknown> | null;
  graph: { nodes: { id: string; type: string; name?: string; enabled?: boolean }[]; edges: { from: string; to: string; fromHandle?: string }[] };
}
export interface InstallResult {
  workflow: { id: string; name: string; status: string };
  issues: { level: string; code?: string; message: string; nodeId?: string }[];
  missing: string[]; applied: string[]; template: { id: string; name: string; version: number };
  incomplete: boolean; requiresConfirmation: boolean; risks: { kind: RiskKind; label: string }[]; nextSteps: string[];
}

export const RISK_SHORT: Record<RiskKind, string> = {
  buyer_message: "Can reach a buyer", business_record: "Can change a record", financial_document: "Can create a financial document", external_send: "Sends outside Exora",
};

export type Values = Record<string, string | string[]>;
/** What the form starts with: each setting's default, as the text a person would type. A required setting without a default starts empty. */
export function initialValues(params: LibraryParam[]): Values {
  return Object.fromEntries(params.map((p) => [p.key, p.type === "multichoice" ? (Array.isArray(p.default) ? p.default.map(String) : []) : p.default === undefined ? "" : String(p.default)]));
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The same rules the server applies to one setting; an empty string means "no problem". */
export function checkValue(p: LibraryParam, raw: string | string[] | undefined): string {
  const empty = raw === undefined || (Array.isArray(raw) ? raw.length === 0 : raw.trim() === "");
  if (empty) return p.required && p.default === undefined ? "This is needed before the workflow can be published" : "";
  switch (p.type) {
    case "text": case "multiline": return String(raw).trim().length > (p.max ?? 200) ? `At most ${p.max ?? 200} characters` : "";
    case "url": { try { const u = new URL(String(raw).trim()); if (u.protocol !== "https:") return "The address must start with https://"; if (u.username || u.password) return "Do not put a user name or password in the address"; return ""; } catch { return "That is not a web address"; } }
    case "integer": case "number": {
      const n = Number(raw);
      if (!Number.isFinite(n)) return "Enter a number";
      if (p.type === "integer" && !Number.isInteger(n)) return "Enter a whole number";
      if (p.min !== undefined && n < p.min) return `At least ${p.min}`;
      if (p.max !== undefined && n > p.max) return `At most ${p.max}`;
      return "";
    }
    case "choice": return p.options?.some((o) => o.value === raw) ? "" : "Choose one of the options";
    case "multichoice": return Array.isArray(raw) && raw.every((v) => p.options?.some((o) => o.value === v)) ? "" : "Choose from the options";
    case "time": return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(raw)) ? "" : "Use 24-hour time such as 09:30";
    case "weekday": return /^[0-6]$/.test(String(raw)) ? "" : "Choose a day of the week";
    case "uuid": return UUID.test(String(raw).trim()) ? "" : "Paste the id exactly as shown";
  }
}
export function checkAll(params: LibraryParam[], values: Values): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of params) { const m = checkValue(p, values[p.key]); if (m) out[p.key] = m; }
  return out;
}
/** What is sent to the server: only what the person filled in, numbers as numbers. Anything left empty is left out, so the template's own default applies. */
export function configToSend(params: LibraryParam[], values: Values): Record<string, string | number | string[]> {
  const out: Record<string, string | number | string[]> = {};
  for (const p of params) {
    const v = values[p.key];
    if (v === undefined || (Array.isArray(v) ? v.length === 0 : v.trim() === "")) continue;
    out[p.key] = Array.isArray(v) ? v : p.type === "integer" || p.type === "number" || p.type === "weekday" ? Number(v) : v.trim();
  }
  return out;
}
/** The permissions someone still lacks for a list of steps (`can` is the console's permission check). */
export const lacking = (needed: string[], can: (p: never) => boolean) => needed.filter((p) => !can(p as never));
export const listCategories = (items: LibrarySummary[], cats: LibraryCategory[]) => cats.map((c) => ({ ...c, items: items.filter((t) => t.category === c.id) })).filter((c) => c.items.length > 0);
