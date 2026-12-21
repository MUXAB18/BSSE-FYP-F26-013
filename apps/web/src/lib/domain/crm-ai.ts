import { diffDays, money, num } from "../format";
import type { AppData, Buyer, CrmMessage, CrmRecord, CrmRuleId, CrmTask, FactPack, Lead } from "../types";
import { isOpen } from "./leads";
import { isActive } from "./orders";
import { milestoneStatus, outstanding } from "./payments";
import { render, validateReport } from "./reports";

/**
 * F-CRM-05 to F-CRM-09. The "AI" here is rule based and runs in the browser, so it can be tested and
 * explained. It follows the same contract the LLM will have later (see AI_REPORTING.md): every
 * number comes from a fact placeholder filled by code, and nothing is sent without a person approving it.
 */
export interface CrmRef { kind: "lead" | "buyer"; id: string; }
type Input = Pick<AppData, "leads" | "buyers" | "orders">;
const rec = (i: Input, on: CrmRef): CrmRecord | undefined => (on.kind === "lead" ? i.leads.find((l) => l.id === on.id)?.crm : i.buyers.find((b) => b.id === on.id)?.crm);

const lastMessage = (c: CrmRecord): CrmMessage | undefined => [...c.messages].sort((a, b) => a.at.localeCompare(b.at)).at(-1);
const firstName = (c: CrmRecord, fallback: string) => c.contacts[0]?.name.split(" ")[0] ?? fallback;
/** Whole days since the latest message, or null when there is none. */
export const quietDays = (c: CrmRecord, today: string) => { const m = lastMessage(c); return m ? Math.max(0, diffDays(m.at, today)) : null; };

// ---------------------------------------------------------------- next best action

export type SuggestionKind = "reply" | "quote" | "sample" | "nudge" | "convert" | "payment" | "overdue" | "plan" | "reengage";
export interface Draft { channel: "WhatsApp" | "Email"; template: string; facts: FactPack; }
export interface Suggestion {
  /** Stable, so a dismissal or a finished task hides it for good. */
  key: string;
  kind: SuggestionKind;
  on: CrmRef;
  name: string;
  title: string;
  /** Why we suggest it, in plain words. */
  why: string;
  priority: number;
  task: { text: string; due: string };
  draft: Draft | null;
}

const SIGN = "\n\nMusab Industries";
const channelFor = (c: CrmRecord): Draft["channel"] => (lastMessage(c)?.channel === "WhatsApp" || (!c.contacts[0]?.email && c.contacts[0]?.phone) ? "WhatsApp" : "Email");
const mk = (c: CrmRecord, template: string, facts: FactPack): Draft => ({ channel: channelFor(c), template: `Hello {{contact}},\n\n${template}${SIGN}`, facts });
const days = (n: number) => `${num(n)} ${n === 1 ? "day" : "days"}`;

export function suggestions(i: Input, today: string): Suggestion[] {
  const out: Suggestion[] = [];
  const add = (s: Omit<Suggestion, "key" | "draft"> & { draft?: Draft | null }) => out.push({ ...s, key: `${s.kind}:${s.on.id}`, draft: s.draft ?? null });

  const common = (on: CrmRef, name: string, c: CrmRecord, extra: { quote?: boolean } = {}) => {
    const last = lastMessage(c), q = quietDays(c, today), contact = firstName(c, name);
    const open = c.tasks.filter((t) => !t.done);
    const late = open.filter((t) => t.due < today).sort((a, b) => a.due.localeCompare(b.due))[0];
    if (last?.from === "them" && q! >= 1)
      add({ kind: "reply", on, name, priority: 90 + Math.min(q!, 9), title: `Reply to ${contact}`, why: `They wrote ${days(q!)} ago and you have not answered.`,
        task: { text: `Reply to ${contact}`, due: today },
        draft: mk(c, "Thank you for your message. I have read it and will send you a full answer shortly.", { contact }) });
    else if (last?.from === "us" && q! >= 5 && !extra.quote)
      add({ kind: "nudge", on, name, priority: 55 + Math.min(q!, 20), title: `Check in with ${contact}`, why: `Your last message was ${days(q!)} ago and they have not replied.`,
        task: { text: `Check in with ${contact}`, due: today },
        draft: mk(c, "I wanted to check that my last message reached you. Is there anything I can send to help?", { contact }) });
    if (late) add({ kind: "overdue", on, name, priority: 70, title: `Late step: ${late.text}`, why: `Planned for ${late.due}, still open.`, task: { text: late.text, due: today } });
  };

  for (const l of i.leads.filter(isOpen)) {
    const on: CrmRef = { kind: "lead", id: l.id }, c = l.crm, q = quietDays(c, today), last = lastMessage(c), contact = firstName(c, l.company);
    const quoted = l.stage === "quoted";
    common(on, l.company, c, { quote: quoted });
    if (quoted && last?.from === "us" && (q ?? 0) >= 3)
      add({ kind: "quote", on, name: l.company, priority: 80, title: `Chase the quote for ${l.company}`, why: `Quote sent, no answer for ${days(q!)}.`, task: { text: `Chase the quote for ${l.company}`, due: today },
        draft: mk(c, `I wanted to ask whether you had time to look at our quote for {{qty}} pieces, {{value}}. I am glad to adjust it if something needs to change.`, { contact, qty: num(l.quantity), value: money(l.valueMinor, l.currency) }) });
    if (quoted && last?.from === "them" && q! <= 5 && !l.buyerId)
      add({ kind: "convert", on, name: l.company, priority: 75, title: `Make ${l.company} a customer?`, why: "They answered after your quote. If the price is agreed, move them to customers.", task: { text: `Confirm the price with ${contact}`, due: today } });
    if (l.stage === "sampling" && last?.from === "us" && (q ?? 0) >= 5)
      add({ kind: "sample", on, name: l.company, priority: 65, title: `Ask ${contact} about the samples`, why: `Samples went out and nobody has written for ${days(q!)}.`, task: { text: `Ask ${contact} about the samples`, due: today },
        draft: mk(c, "I hope the samples arrived safely. What did you and your team think? I can change the sample or prepare a quote if you are happy.", { contact }) });
    if (!c.tasks.some((t) => !t.done)) add({ kind: "plan", on, name: l.company, priority: 40, title: `Plan a next step for ${l.company}`, why: "Nothing is planned, so this lead can go quiet.", task: { text: `Follow up with ${contact}`, due: today } });
  }

  for (const b of i.buyers) {
    const on: CrmRef = { kind: "buyer", id: b.id }, c = b.crm, contact = firstName(c, b.name);
    common(on, b.name, c);
    for (const o of i.orders.filter((x) => x.buyerId === b.id)) {
      const m = o.milestones.filter((x) => outstanding(x) > 0 && ["overdue", "due"].includes(milestoneStatus(x, today))).sort((x, y) => (x.dueDate ?? "").localeCompare(y.dueDate ?? ""))[0];
      if (!m) continue;
      const overdue = milestoneStatus(m, today) === "overdue";
      add({ kind: "payment", on, name: b.name, priority: overdue ? 88 : 60, title: `${overdue ? "Chase" : "Remind about"} payment for ${o.buyerPoNo}`, why: `${money(outstanding(m), o.currency)} ${overdue ? `was due ${m.dueDate}` : `is due ${m.dueDate}`}.`,
        task: { text: `${overdue ? "Chase" : "Remind about"} payment for ${o.buyerPoNo}`, due: today },
        draft: mk(c, `This is a friendly reminder that {{amount}} for order {{po}} is ${overdue ? "overdue since" : "due on"} {{due}}. Please share the transfer reference once it is sent.`, { contact, amount: money(outstanding(m), o.currency), po: o.buyerPoNo, due: m.dueDate ?? "" }) });
      break;
    }
    const q = quietDays(c, today);
    if (q !== null && q >= 30 && !i.orders.some((o) => o.buyerId === b.id && isActive(o)))
      add({ kind: "reengage", on, name: b.name, priority: 50, title: `Reconnect with ${b.name}`, why: `No contact for ${days(q)} and no open order.`, task: { text: `Reconnect with ${contact}`, due: today },
        draft: mk(c, "It has been a while since we last spoke. Do you have new products or quantities planned for this season? I would be glad to send an updated price list.", { contact }) });
  }
  return out.sort((a, b) => b.priority - a.priority || a.key.localeCompare(b.key));
}

/** Text a person can read and edit. Placeholders are filled by code, never typed by the model. */
export const draftText = (d: Draft) => render(d.template, d.facts);
/** Reasons a draft may not be used. Empty means it can go out. */
export const draftErrors = (d: Draft, vendorNames: string[]) => validateReport(d.template, d.facts, vendorNames);

// ---------------------------------------------------------------- automations

export type RuleId = CrmRuleId;
export const RULES: { id: RuleId; label: string; text: string }[] = [
  { id: "new_lead", label: "Welcome new leads", text: "A new lead with no plan gets a first step: introduce us." },
  { id: "unanswered", label: "Never leave a message unanswered", text: "If they wrote last and a day has passed, add a step to reply." },
  { id: "quiet_lead", label: "Wake up quiet leads", text: "An open lead with no news for 7 days gets a follow-up step." },
  { id: "quote_chase", label: "Chase quotes", text: "Three days after you quote and hear nothing, add a step to chase." },
  { id: "payment_overdue", label: "Chase overdue payments", text: "A payment that is late gets a step for the customer." },
];
export const defaultRules = (): Record<RuleId, boolean> => ({ new_lead: true, unanswered: true, quiet_lead: true, quote_chase: true, payment_overdue: false });

export interface AutoItem { rule: RuleId; on: CrmRef; name: string; task: CrmTask; }
export interface AutoLog { id: string; at: string; rule: RuleId; name: string; text: string; }

/** The steps the enabled rules would add right now. Running it twice adds nothing new. */
export function planAutomation(i: Input, rules: Record<RuleId, boolean>, today: string): AutoItem[] {
  const out: AutoItem[] = [];
  const add = (rule: RuleId, on: CrmRef, name: string, text: string) => {
    if (!rules[rule]) return;
    const c = rec(i, on);
    if (!c || c.tasks.some((t) => !t.done && t.text === text) || c.tasks.some((t) => t.id === `auto-${rule}-${on.id}-${today}`)) return;
    out.push({ rule, on, name, task: { id: `auto-${rule}-${on.id}-${today}`, text, due: today, done: false } });
  };
  const watch = (on: CrmRef, name: string, c: CrmRecord, stage?: Lead["stage"]) => {
    const last = lastMessage(c), q = quietDays(c, today), who = firstName(c, name);
    if (last?.from === "them" && q! >= 1) add("unanswered", on, name, `Reply to ${who}`);
    if (stage && stage !== "won" && stage !== "lost") {
      if (stage === "quoted" && last?.from === "us" && q! >= 3) add("quote_chase", on, name, `Chase the quote for ${name}`);
      else if (q !== null && q >= 7) add("quiet_lead", on, name, `Follow up with ${who}: no news for ${days(q)}`);
      if (stage === "new" && !c.tasks.length) add("new_lead", on, name, `Introduce us to ${who}`);
    }
  };
  for (const l of i.leads) watch({ kind: "lead", id: l.id }, l.company, l.crm, l.stage);
  for (const b of i.buyers) {
    watch({ kind: "buyer", id: b.id }, b.name, b.crm);
    for (const o of i.orders.filter((x) => x.buyerId === b.id))
      if (o.milestones.some((m) => milestoneStatus(m, today) === "overdue")) add("payment_overdue", { kind: "buyer", id: b.id }, b.name, `Chase overdue payment for ${o.buyerPoNo}`);
  }
  return out;
}

// ---------------------------------------------------------------- customer health

export interface Health { score: number; grade: "Healthy" | "Watch" | "At risk"; reasons: { text: string; points: number; max: number }[]; }

/** Explainable like the lead score: the parts shown always add up to the score. */
export function customerHealth(b: Buyer, i: Pick<AppData, "orders">, today: string): Health {
  const c = b.crm, q = quietDays(c, today), last = lastMessage(c);
  const orders = i.orders.filter((o) => o.buyerId === b.id), open = orders.filter(isActive).length;
  const ms = orders.flatMap((o) => o.milestones), late = ms.some((m) => milestoneStatus(m, today) === "overdue"), soon = ms.some((m) => milestoneStatus(m, today) === "due");
  const tasks = c.tasks.filter((t) => !t.done), overdueTask = tasks.some((t) => t.due < today);
  const touch = q === null ? 0 : q <= 7 ? 30 : q <= 21 ? 20 : q <= 45 ? 10 : 3;
  const work = open >= 2 ? 25 : open === 1 ? 18 : orders.length ? 8 : 0;
  const pay = late ? 5 : soon ? 15 : 25;
  const reply = last?.from === "them" && q! <= 14 ? 10 : last?.from === "us" && q! <= 14 ? 6 : 0;
  const plan = !tasks.length ? 0 : overdueTask ? 3 : 10;
  const score = touch + work + pay + reply + plan;
  return {
    score, grade: score >= 70 ? "Healthy" : score >= 45 ? "Watch" : "At risk",
    reasons: [
      { text: q === null ? "No messages logged" : q === 0 ? "Spoke today" : `Last contact ${days(q)} ago`, points: touch, max: 30 },
      { text: open ? `${open} open ${open === 1 ? "order" : "orders"}` : orders.length ? "Past orders only" : "No orders yet", points: work, max: 25 },
      { text: late ? "A payment is overdue" : soon ? "A payment is due soon" : "Payments on time", points: pay, max: 25 },
      { text: reply === 10 ? "They wrote recently" : reply === 6 ? "You wrote recently" : "No recent exchange", points: reply, max: 10 },
      { text: !tasks.length ? "No next step planned" : overdueTask ? "A next step is late" : "Next step planned", points: plan, max: 10 },
    ],
  };
}

// ---------------------------------------------------------------- paste a message, get a lead

export interface LeadDraft { company: string; contact: string; email: string; phone: string; country: string; quantity: number | null; templateId: string; }
const COUNTRIES = ["Germany", "United Kingdom", "United States", "Spain", "Netherlands", "France", "Switzerland", "Sweden", "Australia", "United Arab Emirates", "Italy", "Canada", "Denmark", "Norway", "Turkey", "Saudi Arabia"];
const PRODUCTS: [RegExp, string][] = [
  [/thermo|bonded/i, "fb-thermo"], [/hand[- ]?stitch/i, "fb-hand"], [/glove|boxing|sparring/i, "gloves"], [/surgical|instrument|forceps|scissor/i, "surgical"],
  [/jersey|kit|shirt|garment|sublimat|rugby|teamwear/i, "garment"], [/ball|football|soccer|futsal/i, "fb-machine"],
];
const titleCase = (s: string) => s.replace(/\b\w/g, (m) => m.toUpperCase());

/** Stand-in for the LLM lead intake: pattern matching, no network. A person confirms every field before saving. */
export function readLeadText(text: string): LeadDraft {
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0] ?? "";
  const phone = /\+\d[\d\s-]{7,}\d/.exec(text)?.[0].trim() ?? "";
  const qty = /(\d{1,3}(?:,\d{3})+|\d{2,6})\s*(?:pcs|pieces|balls|footballs|pairs|sets|units|shirts|jerseys|kits|gloves)\b/i.exec(text);
  const country = COUNTRIES.find((c) => text.toLowerCase().includes(c.toLowerCase())) ?? "";
  const named = /(?:\bI am|\bI'm|\bmy name is|\bthis is)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/.exec(text)?.[1]
    ?? /(?:regards|thanks|best|cheers|sincerely)[,.!]?\s*\n+\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i.exec(text)?.[1] ?? "";
  const org = /(?:\bfrom|\bat|\bwith|\bof)\s+((?:[A-Z][\w&.'-]*\s?){1,4}(?:GmbH|Ltd|LLC|Inc|AG|BV|SARL|S\.L\.|Co\.|Supply|Sport|Sports|Trading|Kits|Teamsport)?)/.exec(text)?.[1]?.trim()
    ?? (email ? titleCase(email.split("@")[1].split(".")[0].replace(/-/g, " ")) : "");
  return {
    company: org.replace(/\s+$/, ""), contact: named, email, phone, country, quantity: qty ? Number(qty[1].replace(/,/g, "")) : null,
    templateId: PRODUCTS.find(([re]) => re.test(text))?.[1] ?? "fb-machine",
  };
}

/** What is still missing before a draft can be saved as a lead. */
export function leadDraftGaps(d: LeadDraft): string[] {
  const g: string[] = [];
  if (!d.company.trim()) g.push("company name");
  if (!d.email.trim() && !d.phone.trim()) g.push("email or phone");
  if (!d.quantity) g.push("quantity");
  return g;
}
