import type { AppData, Flow, FlowAction, FlowCondition, FlowRun, LinkedAccount, LinksState, ProviderId } from "../types";
import { trackingUrl } from "./delivery";

/**
 * Demo copy of the rules in packages/shared (catalog) and packages/domain (templates, conditions, validation).
 * flows.test.ts fails if the two disagree, so the screen cannot promise something the backend refuses.
 */
export type Ctx = Record<string, unknown>;
export type Capability = "send_message" | "post_page" | "append_row" | "call_webhook";
export interface ProviderInfo {
  id: ProviderId; name: string; group: string; auth: "credentials" | "oauth"; can: Capability[]; build: "ready" | "needs-your-app-registration";
  cost: "free" | "limits" | "may-cost"; costNote: string; dailyLimit?: number;
  fields: { key: string; label: string; secret: boolean; hint: string }[]; prerequisites: string[];
}
/** Built into Exora itself: always there, nothing to connect, and not part of the backend provider catalog. */
export const BUILT_IN: ProviderId[] = ["exora_sheets"];
export const PROVIDERS: ProviderInfo[] = [
  { id: "exora_sheets", name: "Exora Sheets (built in)", group: "Data", auth: "credentials", can: ["append_row"], build: "ready", cost: "free", costNote: "Free. Built in, nothing to connect. Download any sheet as CSV and open it in Excel or Google Sheets.", fields: [], prerequisites: [] },
  { id: "gmail", name: "Gmail", group: "Messaging", auth: "oauth", can: ["send_message"], build: "needs-your-app-registration", cost: "limits", costNote: "Free. Gmail allows about 500 emails a day on a personal account, so Exora stops at 400.", dailyLimit: 400,
    fields: [], prerequisites: ["A Google Cloud project (yours) with the Gmail API on and an OAuth client", "The gmail.send permission is a sensitive scope: until Google verifies the app, only test users you list can connect", "Gmail allows about 500 emails a day per personal account, 2000 on Google Workspace"] },
  { id: "outlook", name: "Outlook / Microsoft 365", group: "Messaging", auth: "oauth", can: ["send_message"], build: "needs-your-app-registration", cost: "limits", costNote: "Free. Microsoft limits sending (about 300 a day on outlook.com, far more on Microsoft 365), so Exora stops at 300.", dailyLimit: 300,
    fields: [], prerequisites: ["A Microsoft Entra app registration (yours) with the delegated permissions Mail.Send and User.Read, and a client secret", "A work or school account may need an administrator to allow the app; a personal outlook.com account does not", "Microsoft does not say whether a message arrived, only that it accepted it"] },
  { id: "telegram_bot", name: "Telegram bot", group: "Messaging", auth: "credentials", can: ["send_message"], build: "ready", cost: "free", costNote: "Free. Telegram does not charge for bots.",
    fields: [{ key: "botToken", label: "Bot token", secret: true, hint: "From @BotFather after /newbot" }, { key: "chatId", label: "Default chat id", secret: false, hint: "Your group or channel id" }],
    prerequisites: ["Create a bot with @BotFather (free, two minutes)", "Add the bot to the group or channel it should write to"] },
  { id: "email_smtp", name: "Email (SMTP)", group: "Messaging", auth: "credentials", can: ["send_message"], build: "ready", cost: "limits", costNote: "Free with your own mailbox. Most mailboxes cap daily sending, so Exora stops at 200.", dailyLimit: 200,
    fields: [{ key: "host", label: "SMTP host", secret: false, hint: "smtp.gmail.com" }, { key: "port", label: "Port", secret: false, hint: "587" }, { key: "user", label: "Username", secret: false, hint: "you@musab.example" }, { key: "pass", label: "Password or app password", secret: true, hint: "Gmail needs an app password" }, { key: "from", label: "From address", secret: false, hint: "Musab Industries <orders@musab.example>" }],
    prerequisites: ["A mailbox that allows SMTP sign-in (Gmail: turn on 2-step verification, then create an app password)", "For many emails a day use a sending service and set SPF and DKIM on your domain"] },
  { id: "webhook", name: "Webhook (n8n, Zapier, Make, any URL)", group: "Automation", auth: "credentials", can: ["call_webhook"], build: "ready", cost: "free", costNote: "Free. Self-hosted n8n costs nothing; Zapier and Make have free plans with monthly limits.",
    fields: [{ key: "url", label: "Webhook URL", secret: true, hint: "The Webhook node URL from n8n, Zapier or Make" }, { key: "signingSecret", label: "Signing secret", secret: true, hint: "Optional. We sign every call with it (HMAC SHA-256)" }],
    prerequisites: ["Free option: self-host n8n (community edition) or use any service that gives you a webhook URL", "The URL must be public HTTPS; private and local addresses are refused"] },
  { id: "whatsapp_cloud", name: "WhatsApp Business (Cloud API)", group: "Messaging", auth: "credentials", can: ["send_message"], build: "ready", cost: "may-cost", costNote: "Meta can charge per conversation, mainly for business-started messages with templates. Check Meta's current price list before turning it on.",
    fields: [{ key: "phoneNumberId", label: "Phone number ID", secret: false, hint: "Meta App > WhatsApp > API setup" }, { key: "accessToken", label: "Permanent access token", secret: true, hint: "System user token, not the 24 hour test token" }, { key: "wabaId", label: "WhatsApp Business Account ID", secret: false, hint: "Needed to list approved templates" }],
    prerequisites: ["A Meta developer app with the WhatsApp product, and a verified Meta Business account", "A phone number that is not already on the WhatsApp app", "Messages to a customer who has not written in the last 24 hours must use a template Meta has approved"] },
  { id: "facebook_page", name: "Facebook Page", group: "Social", auth: "oauth", can: ["post_page", "send_message"], build: "needs-your-app-registration", cost: "free", costNote: "Free. Posting to your own Page costs nothing.", fields: [],
    prerequisites: ["A Meta developer app (yours, registered to Musab Industries)", "App review for pages_manage_posts and pages_messaging before anyone outside your own team can connect", "You must be an admin of the Page"] },
  { id: "instagram", name: "Instagram professional account", group: "Social", auth: "oauth", can: ["post_page", "send_message"], build: "needs-your-app-registration", cost: "limits", costNote: "Free. Instagram allows about 100 API posts a day, so Exora stops at 50.", dailyLimit: 50, fields: [],
    prerequisites: ["A professional (business or creator) Instagram account linked to a Facebook Page", "The same Meta app as Facebook, with instagram_content_publish and instagram_manage_messages approved"] },
  { id: "google_sheets", name: "Google Sheets", group: "Data", auth: "oauth", can: ["append_row"], build: "needs-your-app-registration", cost: "free", costNote: "Free. Google Sheets has generous free limits.", fields: [],
    prerequisites: ["A Google Cloud project with the Sheets API on and an OAuth client (yours)", "Until Google verifies the app, only test users you list can connect"] },
];
export const provider = (id: ProviderId) => PROVIDERS.find((p) => p.id === id)!;

export interface EventInfo { topic: string; label: string; live: boolean; fields: string[] }
const base = ["org.name", "event.at"];
export const EVENTS: EventInfo[] = [
  { topic: "report.approved", label: "A report was approved", live: true, fields: [...base, "report.id", "report.kind", "report.trigger", "customer.name", "customer.email", "customer.phone", "trackingUrl"] },
  { topic: "delivery.failed", label: "A message could not be delivered", live: true, fields: [...base, "delivery.channel", "delivery.recipient", "delivery.error", "customer.name", "trackingUrl"] },
  { topic: "delivery.delivered", label: "A message was delivered", live: true, fields: [...base, "delivery.channel", "delivery.recipient", "customer.name", "trackingUrl"] },
  { topic: "webhook.received", label: "Something called your hook URL", live: true, fields: [...base, "data.*"] },
  { topic: "lead.created", label: "A new lead arrived", live: false, fields: [...base, "lead.name", "lead.source", "lead.product", "lead.contact"] },
  { topic: "order.status_changed", label: "An order changed status", live: false, fields: [...base, "order.po", "order.status", "customer.name"] },
  { topic: "payment.overdue", label: "A payment is overdue", live: false, fields: [...base, "order.po", "order.balance", "order.due", "customer.name", "customer.email", "customer.phone"] },
];
export const eventInfo = (t: string) => EVENTS.find((e) => e.topic === t);

// ------------------------------------------------------------ templates and conditions

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
export const placeholders = (t: string) => [...t.matchAll(PLACEHOLDER)].map((m) => m[1]!);
export function getPath(ctx: Ctx, path: string): unknown {
  let cur: unknown = ctx;
  for (const part of path.split(".")) { if (cur === null || typeof cur !== "object") return undefined; cur = Object.hasOwn(cur, part) ? (cur as Ctx)[part] : undefined; }
  return cur;
}
export class MissingValue extends Error { constructor(readonly path: string) { super(`No value for {{${path}}}`); } }
export function renderTemplate(template: string, ctx: Ctx): string {
  return template.replace(PLACEHOLDER, (_m, path: string) => { const v = getPath(ctx, path); if (v === undefined || v === null || v === "") throw new MissingValue(path); return String(v); });
}
export function holds(c: FlowCondition, ctx: Ctx): boolean {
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
export const matches = (cs: FlowCondition[], ctx: Ctx) => cs.every((c) => holds(c, ctx));
const fieldAllowed = (allowed: string[], path: string) => allowed.some((f) => f === path || (f.endsWith(".*") && path.startsWith(f.slice(0, -1))));
const textsOf = (a: FlowAction) => a.type === "send_message" ? [a.to, a.text] : a.type === "post_page" ? [a.text] : a.type === "append_row" ? [a.tab, ...a.values] : [];
const NEEDS: Record<FlowAction["type"], Capability> = { send_message: "send_message", post_page: "post_page", append_row: "append_row", call_webhook: "call_webhook" };

export function validateFlow(f: Pick<Flow, "name" | "event" | "conditions" | "actions">, accounts: LinkedAccount[]): string[] {
  const errors: string[] = [], ev = eventInfo(f.event);
  if (!f.name.trim()) errors.push("Give it a name");
  if (!ev) return [...errors, "Pick an event"];
  if (!f.actions.length) errors.push("Add at least one step");
  for (const c of f.conditions) if (!fieldAllowed(ev.fields, c.field)) errors.push(`Condition field "${c.field}" is not available for "${ev.label}"`);
  f.actions.forEach((a, i) => {
    const n = i + 1, acc = accounts.find((x) => x.id === a.accountId);
    if (!acc) { errors.push(`Step ${n}: pick a linked account`); return; }
    if (!provider(acc.provider).can.includes(NEEDS[a.type])) errors.push(`Step ${n}: ${provider(acc.provider).name} cannot do "${a.type}"`);
    for (const p of textsOf(a).flatMap(placeholders)) if (!fieldAllowed(ev.fields, p)) errors.push(`Step ${n}: {{${p}}} is not available for "${ev.label}"`);
    if (a.type === "post_page" && acc.provider === "instagram" && !a.imageUrl) errors.push(`Step ${n}: Instagram posts need an image`);
    if (a.type === "send_message" && !a.to.trim() && acc.provider !== "telegram_bot") errors.push(`Step ${n}: say who to send it to`);
    if ((a.type === "send_message" || a.type === "post_page") && !a.text.trim()) errors.push(`Step ${n}: fill in the message`);
  });
  return errors;
}

/** Stand-in values for the editor preview: nothing is sent. */
export function sampleContext(topic: string): Ctx {
  const ctx: Ctx = {};
  for (const f of (eventInfo(topic)?.fields ?? []).filter((x) => !x.endsWith("*"))) { const parts = f.split("."); let cur = ctx; parts.forEach((p, i) => { if (i === parts.length - 1) cur[p] = `[${f}]`; else cur = (cur[p] ??= {}) as Ctx; }); }
  ctx.data = { example: "[data.example]" };
  return ctx;
}

// ------------------------------------------------------------ running

type Src = Pick<AppData, "reports" | "buyers" | "orders" | "delivery" | "links">;
const ORG = "Musab Industries";
/** Only allow-listed customer facts reach a template: never vendors, workers or prices. */
export function contextFor(s: Src, topic: string, id: string, at: string): Ctx | null {
  const base: Ctx = { org: { name: ORG }, event: { at } };
  const cust = (buyerId: string) => { const b = s.buyers.find((x) => x.id === buyerId); return b ? { name: b.name, email: b.contactEmail || b.crm.contacts[0]?.email || "", phone: b.crm.contacts[0]?.phone ?? "" } : undefined; };
  if (topic === "report.approved") {
    const r = s.reports.find((x) => x.id === id), o = r && s.orders.find((x) => x.id === r.orderId);
    return r && o ? { ...base, report: { id: r.id, kind: r.kind, trigger: r.trigger }, customer: cust(r.buyerId), trackingUrl: trackingUrl(o) } : null;
  }
  if (topic === "delivery.failed" || topic === "delivery.delivered") {
    const d = s.delivery.items.find((x) => x.id === id), r = d && s.reports.find((x) => x.id === d.reportId), o = r && s.orders.find((x) => x.id === r.orderId);
    return d && o ? { ...base, delivery: { channel: d.channel, recipient: d.to, error: d.error ?? "" }, customer: cust(d.buyerId), trackingUrl: trackingUrl(o) } : null;
  }
  return null;
}

export const sheetFor = (tab: string, s: LinksState) => s.sheets[tab] ?? [];

/** Runs every matching automation once for this event. The run id makes a repeat a no-op, like the backend's unique (automation, event). */
export function runFlows(links: LinksState, topic: string, eventKey: string, ctx: Ctx, at: string, only?: string): LinksState {
  let out = links;
  for (const f of links.flows.filter((x) => x.enabled && x.event === topic && (!only || x.id === only))) {
    const runId = `${f.id}:${eventKey}`;
    if (out.runs.some((r) => r.id === runId) || !matches(f.conditions, ctx)) continue;
    const lines: string[] = []; let status: FlowRun["status"] = "succeeded"; let sheets = out.sheets;
    for (let i = 0; i < f.actions.length; i++) {
      const a = f.actions[i]!, acc = out.accounts.find((x) => x.id === a.accountId);
      try {
        if (!acc || acc.status !== "connected") throw new Error(acc ? `${acc.label} needs attention` : "The account was removed");
        if (a.type === "send_message") lines.push(`Sent to ${renderTemplate(a.to, ctx) || "the default chat"} on ${acc.label}: "${renderTemplate(a.text, ctx)}"`);
        else if (a.type === "post_page") lines.push(`Posted on ${acc.label}: "${renderTemplate(a.text, ctx)}"${a.imageUrl ? " with an image" : ""}`);
        else if (a.type === "append_row") { const tab = renderTemplate(a.tab, ctx); sheets = { ...sheets, [tab]: [...(sheets[tab] ?? []), a.values.map((v) => renderTemplate(v, ctx))] }; lines.push(`Added a row to the "${tab}" sheet`); }
        else lines.push(`Called ${acc.label} with the event details, signed`);
      } catch (e) {
        lines.push(`Step ${i + 1} stopped: ${e instanceof MissingValue ? `${e.message}, so nothing was sent` : (e as Error).message}`); status = "failed"; break;
      }
    }
    out = { ...out, sheets, runs: [{ id: runId, flowId: f.id, flowName: f.name, event: topic, at, status, lines }, ...out.runs].slice(0, 200) };
  }
  return out;
}

// ------------------------------------------------------------ recipes

export interface Recipe { id: string; title: string; why: string; needs: ProviderId[]; make(accountId: string): Omit<Flow, "id" | "enabled"> }
export const RECIPES: Recipe[] = [
  { id: "email-client", title: "Email your client when their report is approved", why: "The client gets the update in their own inbox, from your address, with a live tracking link. Use this instead of the Delivery page's automatic email, not as well.", needs: ["gmail", "email_smtp"],
    make: (a) => ({ name: "Email clients on approval", event: "report.approved", conditions: [], actions: [{ type: "send_message", accountId: a, to: "{{customer.email}}", text: "Update on your order from Musab Industries\n\n{{report.trigger}}\n\nFollow it live: {{trackingUrl}}" }] }) },
  { id: "delay-telegram", title: "Tell the team on Telegram about every delay report", why: "You hear about a late order the moment it is approved, not at the end of the day.", needs: ["telegram_bot"],
    make: (a) => ({ name: "Delay reports to Telegram", event: "report.approved", conditions: [{ field: "report.kind", op: "eq", value: "delay" }], actions: [{ type: "send_message", accountId: a, to: "", text: "Delay report approved for {{customer.name}}: {{report.trigger}}. Their tracking page: {{trackingUrl}}" }] }) },
  { id: "log-sheet", title: "Write every approved report into a sheet", why: "A running log in Exora Sheets (nothing to connect). Download it as CSV and open it in Excel or Google Sheets.", needs: ["exora_sheets", "google_sheets"],
    make: (a) => ({ name: "Log reports to a sheet", event: "report.approved", conditions: [], actions: [{ type: "append_row", accountId: a, tab: "Reports", values: ["{{event.at}}", "{{customer.name}}", "{{report.kind}}", "{{report.trigger}}", "{{trackingUrl}}"] }] }) },
  { id: "failed-telegram", title: "Alert me on Telegram when a message fails to reach a customer", why: "A wrong number or full inbox is found in minutes, not when the customer complains.", needs: ["telegram_bot"],
    make: (a) => ({ name: "Failed deliveries to Telegram", event: "delivery.failed", conditions: [], actions: [{ type: "send_message", accountId: a, to: "", text: "Could not reach {{customer.name}} by {{delivery.channel}}: {{delivery.error}}" }] }) },
  { id: "n8n-all", title: "Send every approved report to n8n", why: "Let n8n, Zapier or Make do anything else you can think of: CRM, invoices, Slack, more.", needs: ["webhook"],
    make: (a) => ({ name: "Approved reports to n8n", event: "report.approved", conditions: [], actions: [{ type: "call_webhook", accountId: a }] }) },
];

const recipe = (id: string) => RECIPES.find((r) => r.id === id)!;
export const seedLinks = (at: string): LinksState => ({
  accounts: [
    { id: "acc-tg", provider: "telegram_bot", label: "Orders team bot", status: "connected", detail: "@musab_orders_bot", at },
    { id: "acc-sheet", provider: "exora_sheets", label: "Exora Sheets", status: "connected", detail: "Built in, download as CSV", at },
    { id: "acc-n8n", provider: "webhook", label: "n8n", status: "connected", detail: "n8n.musab.example", at },
  ],
  flows: [
    { id: "flow-delay", enabled: true, ...recipe("delay-telegram").make("acc-tg") },
    { id: "flow-sheet", enabled: true, ...recipe("log-sheet").make("acc-sheet") },
  ],
  runs: [], sheets: { Reports: [] },
});

// ------------------------------------------------------------ pasted credentials

const REQUIRED: Partial<Record<ProviderId, string[]>> = { telegram_bot: ["botToken"], email_smtp: ["host", "port", "user", "pass", "from"], webhook: ["url"], whatsapp_cloud: ["phoneNumberId", "accessToken"] };
/** Same checks the API makes, so the form can say what is wrong before anything is sent. */
export function credentialProblems(id: ProviderId, v: Record<string, string>): string[] {
  const info = provider(id), out: string[] = [];
  for (const k of REQUIRED[id] ?? []) if (!v[k]?.trim()) out.push(`${info.fields.find((f) => f.key === k)?.label ?? k} is required`);
  if (v.botToken?.trim() && !/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(v.botToken.trim())) out.push("Bot token: that does not look like a bot token (12345:ABC...)");
  if (v.port?.trim() && !(/^\d+$/.test(v.port.trim()) && +v.port >= 1 && +v.port <= 65535)) out.push("Port: must be a number from 1 to 65535");
  if (v.phoneNumberId?.trim() && !/^\d{6,20}$/.test(v.phoneNumberId.trim())) out.push("Phone number ID: digits only");
  if (v.url?.trim()) {
    try {
      const u = new URL(v.url.trim()), h = u.hostname.toLowerCase();
      if (u.protocol !== "https:") out.push("Webhook URL: use an https:// URL");
      else if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) out.push("Webhook URL: local and private addresses are not allowed");
    } catch { out.push("Webhook URL: not a valid URL"); }
  }
  return out;
}
