import { diffDays, fmtDate, money, plural } from "../format";
import type { AppData, Buyer, Order } from "../types";
import type { Promise_ } from "./dpe";
import { isOpen, nextTask } from "./leads";
import { STATUS_LABEL } from "./order-report";
import { isActive, producedPct } from "./orders";
import { milestoneStatus, outstanding } from "./payments";

/**
 * Exora AI, the chat assistant (F-UX-03). Like the CRM assistant it is rule based and runs in the browser: it reads
 * the app's own data, every number in an answer is filled in by code, and a draft is only ever copied, never sent.
 * Drafts for buyers use the same allow-list of facts as reports: no vendor names, no worker names.
 */
export interface Line { text: string; sub?: string; href?: string }
export interface Reply {
  text: string;
  lines?: Line[];
  /** A message the person can copy and send. */
  draft?: { to: string; text: string };
  /** Questions worth asking next, shown as buttons. */
  follow?: string[];
}
export type Data = Pick<AppData, "orders" | "buyers" | "leads" | "issues" | "reports"> & { promises: Map<string, Promise_>; today: string; orgName: string };

export const STARTERS = ["What needs me today?", "Which orders are late?", "Who owes us money?", "Leads to follow up", "Draft an update for a customer", "How do I change the colours?"];
const MAX_LINES = 5;
/** Words that name nearly every company, so they are no use for telling two customers apart. */
const COMMON = new Set(["group", "limited", "ltd", "inc", "llc", "sports", "sport", "goods", "trading", "international", "co", "company", "gmbh", "the", "and"]);

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const has = (q: string, re: RegExp) => re.test(q);

/** An order the person named by its code or by the buyer's PO number. */
export function findOrder(q: string, orders: Order[]): Order | undefined {
  const f = flat(q);
  return orders.find((o) => f.includes(flat(o.code))) ?? orders.find((o) => o.buyerPoNo && f.includes(flat(o.buyerPoNo)));
}
/** A customer the person named, by full name or by its first distinctive word. */
export function findBuyer(q: string, buyers: Buyer[]): Buyer | undefined {
  const l = q.toLowerCase(), w = new Set(words(q));
  return buyers.find((b) => l.includes(b.name.toLowerCase()))
    ?? buyers.find((b) => { const first = words(b.name).find((x) => x.length >= 4 && !COMMON.has(x)); return !!first && w.has(first); });
}

const RANK = { late: 0, at_risk: 1, on_track: 2 } as const;
const risk = (d: Data, o: Order) => d.promises.get(o.id)?.risk ?? "on_track";
const urgent = (d: Data) => d.orders.filter(isActive).sort((a, b) => RANK[risk(d, a)] - RANK[risk(d, b)] || (a.promisedShipDate ?? "9").localeCompare(b.promisedShipDate ?? "9"));
const buyerOf = (d: Data, o: Order) => d.buyers.find((b) => b.id === o.buyerId);
const more = (n: number, what: string) => (n > MAX_LINES ? ` ${n - MAX_LINES} more are on the page.` : "") + (n ? "" : ` No ${what}.`);

/** The ship date the buyer should be told: the likely date when the plan has slipped, the promised one otherwise. */
const shipDate = (d: Data, o: Order) => { const p = d.promises.get(o.id); return risk(d, o) === "late" && p ? p.p50 : o.promisedShipDate ?? o.requestedShipDate; };

/** A status update for the customer. Only facts the buyer may see. */
export function draftUpdate(d: Data, o: Order): Reply {
  const b = buyerOf(d, o);
  const first = b?.crm.contacts[0]?.name.split(" ")[0] ?? b?.name ?? "there";
  const r = risk(d, o);
  const when = fmtDate(shipDate(d, o));
  const tail = r === "late" ? `We now expect to ship on ${when} and will tell you at once if that changes.` : r === "at_risk" ? `The ship date of ${when} is tight and we are watching it closely.` : `Your goods are on track to ship on ${when}.`;
  const text = [`Hello ${first},`, "", `Here is the latest on ${o.code} (${o.description || "your order"}, PO ${o.buyerPoNo || "not given"}).`,
    `Status: ${STATUS_LABEL[o.status]}. ${producedPct(o)}% of the pieces are finished.`, tail, "", "Thank you for your patience.", d.orgName].join("\n");
  return { text: `Here is a draft for ${b?.name ?? "the customer"} about ${o.code}. Read it, change what you like, then copy it into WhatsApp or email.`, draft: { to: b?.name ?? "Customer", text }, follow: [`When will ${o.code} ship?`] };
}

function whereIs(d: Data, o: Order): Reply {
  const r = risk(d, o), p = d.promises.get(o.id);
  const verdict = r === "late" ? `It will miss the promised date. The likely ship date is ${p ? fmtDate(p.p50) : "not known yet"}.` : r === "at_risk" ? "The date is tight." : "It is on track.";
  return { text: `${o.code} is ${STATUS_LABEL[o.status].toLowerCase()}, ${producedPct(o)}% of the pieces are finished, and the promised ship date is ${fmtDate(o.promisedShipDate ?? o.requestedShipDate)}. ${verdict}`, lines: [{ text: `Open ${o.code}`, sub: buyerOf(d, o)?.name, href: `/orders/${o.id}` }], follow: [`Draft an update for ${o.code}`] };
}

function late(d: Data): Reply {
  const at = urgent(d).filter((o) => risk(d, o) !== "on_track");
  if (!at.length) return { text: "Nothing is late or at risk right now. Every running order is on track.", follow: ["What needs me today?"] };
  const lates = at.filter((o) => risk(d, o) === "late").length;
  return { text: `${plural(at.length, "order")} need attention: ${lates} will miss the promised date${at.length - lates ? ` and ${at.length - lates} is tight` : ""}.${more(at.length, "orders")}`,
    lines: at.slice(0, MAX_LINES).map((o) => ({ text: `${o.code}: ${risk(d, o) === "late" ? "will miss" : "may miss"} ${fmtDate(o.promisedShipDate)}`, sub: buyerOf(d, o)?.name, href: `/orders/${o.id}?tab=lots` })), follow: at[0] ? [`Draft an update for ${at[0].code}`] : undefined };
}

function money_(d: Data): Reply {
  const due = d.orders.flatMap((o) => o.milestones.filter((m) => milestoneStatus(m, d.today) === "overdue").map((m) => ({ o, m })));
  if (!due.length) return { text: "No payment is overdue. Money that is still to come is on the Payments page.", lines: [{ text: "Open payments", href: "/payments" }] };
  const totals = new Map<string, number>();
  for (const { o, m } of due) totals.set(o.currency, (totals.get(o.currency) ?? 0) + outstanding(m));
  const sum = [...totals].map(([c, v]) => money(v, c as Order["currency"])).join(" and ");
  return { text: `${plural(due.length, "payment")} overdue, ${sum} in all.${more(due.length, "payments")}`,
    lines: due.sort((a, b) => (a.m.dueDate ?? "").localeCompare(b.m.dueDate ?? "")).slice(0, MAX_LINES).map(({ o, m }) => ({ text: `${buyerOf(d, o)?.name ?? o.code}: ${money(outstanding(m), o.currency)}`, sub: `${m.label} on ${o.code}, ${plural(diffDays(m.dueDate!, d.today), "day")} late`, href: `/orders/${o.id}?tab=payments` })) };
}

function leads(d: Data): Reply {
  const due = d.leads.filter((l) => isOpen(l) && (nextTask(l.crm.tasks)?.due ?? "9") <= d.today).sort((a, b) => (nextTask(a.crm.tasks)?.due ?? "").localeCompare(nextTask(b.crm.tasks)?.due ?? ""));
  if (!due.length) return { text: "No lead is waiting for a follow-up today.", lines: [{ text: "Open leads", href: "/leads" }] };
  return { text: `${plural(due.length, "lead")} to follow up today.${more(due.length, "leads")}`, lines: due.slice(0, MAX_LINES).map((l) => ({ text: l.company, sub: nextTask(l.crm.tasks)?.text, href: `/leads?id=${l.id}` })) };
}

function today(d: Data): Reply {
  const at = urgent(d).filter((o) => risk(d, o) !== "on_track").length;
  const overdue = d.orders.flatMap((o) => o.milestones).filter((m) => milestoneStatus(m, d.today) === "overdue").length;
  const follow = d.leads.filter((l) => isOpen(l) && (nextTask(l.crm.tasks)?.due ?? "9") <= d.today).length;
  const approvals = d.reports.filter((r) => r.status === "pending_approval").length;
  const open = d.issues.filter((i) => i.status === "open").length;
  const lines: Line[] = [
    ...(at ? [{ text: `${plural(at, "order")} late or at risk`, href: "/orders" }] : []),
    ...(approvals ? [{ text: `${plural(approvals, "buyer report")} waiting for your approval`, href: "/reports?tab=buyer" }] : []),
    ...(overdue ? [{ text: `${plural(overdue, "payment")} overdue`, href: "/payments" }] : []),
    ...(follow ? [{ text: `${plural(follow, "lead")} to follow up`, href: "/leads" }] : []),
    ...(open ? [{ text: `${plural(open, "open issue")} on the floor`, href: "/issues" }] : []),
  ];
  return lines.length ? { text: "Here is what is waiting for you:", lines, follow: ["Which orders are late?", "Who owes us money?"] } : { text: "Nothing is waiting for you. New risks, approvals and issues will show up here and on Home." };
}

const HELP: { keys: RegExp; text: string; href: string; label: string }[] = [
  { keys: /colou?r|theme|dark|light|look|appearance|font|text size|bigger|spacing|corner|contrast|motion/, text: "You can change the accent colour (or pick your own), theme, spacing, text size and corners under Settings, Appearance.", href: "/settings?tab=look", label: "Open Appearance" },
  { keys: /menu|sidebar|hide|reorder|home screen|start page/, text: "Hide pages, reorder the menu and choose the Home cards under Settings, Menu and Home.", href: "/settings?tab=menu", label: "Open Menu and Home" },
  { keys: /date format|time format|currency|week start|number format|format/, text: "Date, time and number formats, the first day of the week and the default currency are under Settings, Dates and numbers.", href: "/settings?tab=regional", label: "Open Dates and numbers" },
  { keys: /pipeline|stage|source|scoring|hot lead/, text: "Rename pipeline steps, change lead sources and set when a lead counts as Hot under Settings, Leads and pipeline.", href: "/settings?tab=crm", label: "Open Leads and pipeline" },
  { keys: /capacity|department|promise date|ship date/, text: "Daily capacity for each department is under Settings, Organisation. The ship dates Exora promises are worked out from it.", href: "/settings", label: "Open Organisation" },
  { keys: /team|invite|member|role/, text: "Add people and set their role under Settings, Team.", href: "/settings?tab=team", label: "Open Team" },
  { keys: /backup|export settings|restore|reset/, text: "Save, restore or reset your personal settings under Settings, Backup and reset.", href: "/settings?tab=data", label: "Open Backup and reset" },
  { keys: /email|gmail|mailbox/, text: "Connect the mailbox Exora reads and sends from on the Email page.", href: "/email", label: "Open Email" },
  { keys: /new order|create order|add order|paste/, text: "Start an order from a purchase order, by hand, or by pasting a WhatsApp or email message.", href: "/orders/new", label: "Start a new order" },
  { keys: /add lead|new lead/, text: "Add someone who may buy. They start at the first step of the pipeline.", href: "/leads?new=1", label: "Add a lead" },
  { keys: /add (customer|buyer)|new (customer|buyer)/, text: "Add someone you already sell to.", href: "/buyers?new=1", label: "Add a customer" },
  { keys: /search|shortcut|jump|find/, text: "Press Ctrl K (⌘K on a Mac) anywhere to search orders and customers or jump to a page.", href: "/dashboard", label: "Go Home" },
];

/** One answer for one question. Never throws and never makes a number up. */
export function answer(question: string, d: Data): Reply {
  const q = question.toLowerCase().trim();
  if (!q) return { text: "Ask me about your orders, payments, leads or customers, or ask me to draft a message.", follow: STARTERS.slice(0, 3) };
  if (has(q, /^(hi|hello|hey|salam|assalam)\b/)) return { text: "Hello! I can tell you what needs attention, find late orders and overdue payments, and draft messages for your customers.", follow: STARTERS.slice(0, 4) };
  if (has(q, /^(thanks|thank you|shukria)/)) return { text: "You are welcome. Ask me anything else about your orders." };
  const o = findOrder(q, d.orders), b = findBuyer(q, d.buyers);
  if (has(q, /draft|write|compose|message|email|whatsapp|reply|update (for|to)|tell /)) {
    const pick = o ?? (b ? urgent(d).find((x) => x.buyerId === b.id) ?? d.orders.filter((x) => x.buyerId === b.id).at(-1) : undefined);
    if (pick) return draftUpdate(d, pick);
    if (b) return { text: `${b.name} has no order to write about yet. You can write to them from their page.`, lines: [{ text: `Open ${b.name}`, href: `/buyers?id=${b.id}` }] };
    const top = urgent(d).slice(0, 3);
    return { text: "Which customer or order is it for? Tell me a name or an order code.", follow: top.map((x) => `Draft an update for ${x.code}`) };
  }
  if (o && has(q, /when|ship|eta|status|where|how is|progress|ready|deliver/)) return whereIs(d, o);
  if (o) return whereIs(d, o);
  if (has(q, /late|delay|behind|miss|risk/)) return late(d);
  if (has(q, /owe|owed|payment|pay\b|money|invoice|overdue|unpaid|receivable|outstanding|cash/)) return money_(d);
  if (has(q, /lead|follow.?up|prospect/)) return leads(d);
  if (has(q, /approve|approval|reports?\b/)) { const n = d.reports.filter((r) => r.status === "pending_approval").length; return { text: n ? `${plural(n, "buyer report")} waiting for your approval.` : "No buyer report is waiting for approval.", lines: [{ text: "Open reports", href: n ? "/reports?tab=buyer" : "/reports" }] }; }
  if (has(q, /issue|problem|stuck/)) { const open = d.issues.filter((i) => i.status === "open"); return { text: open.length ? `${plural(open.length, "open issue")} on the floor.${more(open.length, "issues")}` : "No issue is open.", lines: open.slice(0, MAX_LINES).map((i) => ({ text: i.description, sub: d.orders.find((x) => x.id === i.orderId)?.code, href: `/orders/${i.orderId}?tab=timeline` })) }; }
  if (has(q, /today|attention|priority|summary|overview|what should|need me|waiting/)) return today(d);
  const help = HELP.find((h) => h.keys.test(q));
  if (help) return { text: help.text, lines: [{ text: help.label, href: help.href }] };
  if (b) return { text: `${b.name}: ${plural(d.orders.filter((x) => x.buyerId === b.id && isActive(x)).length, "running order")}. I can draft a message for them.`, lines: [{ text: `Open ${b.name}`, href: `/buyers?id=${b.id}` }], follow: [`Draft an update for ${b.name}`] };
  return { text: "I am not sure about that one. I can help with what needs attention, late orders, payments, leads, customer messages and finding your way around Exora.", follow: STARTERS.slice(0, 4) };
}
