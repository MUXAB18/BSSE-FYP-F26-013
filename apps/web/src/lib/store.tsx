"use client";

import { createContext, useContext, useEffect, useMemo, useReducer, useState, type ReactNode } from "react";
import { stageName, templateById, TODAY } from "./demo/catalog";
import { buildDemoData, makeLots } from "./demo/data";
import { activeLoad, computePromise, type Promise_ } from "./domain/dpe";
import { allLotsDone, applyProgress, canTransition, isActive, splitIntoLots } from "./domain/orders";
import { canConvert } from "./domain/leads";
import { planAutomation } from "./domain/crm-ai";
import { advance, enqueueReport, inFlight } from "./domain/delivery";
import { BUILT_IN, contextFor, provider, RECIPES, runFlows, sampleContext } from "./domain/flows";
import { buildMilestones } from "./domain/payments";
import { validateReport } from "./domain/reports";
import { nextStep } from "./domain/simulate";
import { num } from "./format";
import type { AppData, Assignee, Channel, CrmRuleId, Buyer, Contact, CrmMessage, CrmRecord, CrmTask, Currency, Flow, Incoterm, Issue, LinkedAccount, Lead, LeadStage, Member, Order, OrderStatus, ProviderId, Report, Vendor } from "./types";

/**
 * In-memory stand-in for the API. Screens only use useApp(), so swapping this provider for
 * packages/api-client later does not touch them. State resets on reload.
 */
export interface NewOrder {
  buyerId: string; buyerPoNo: string; templateId: string; description: string; quantity: number; lotSize: number;
  unitPriceMinor: number; currency: Currency; incoterm: Incoterm; paymentTerms: string; requestedShipDate: string; notes: string;
}
export interface CrmRef { kind: "lead" | "buyer"; id: string; }
export type Action =
  | { type: "createOrder"; id: string; order: NewOrder }
  | { type: "setStatus"; orderId: string; to: OrderStatus; reason?: string }
  | { type: "progress"; orderId: string; lotId: string; code: string; done: number; rejected: number; actor?: string }
  | { type: "assign"; orderId: string; code: string; lotIds: string[]; assignee: Assignee }
  | { type: "setCapacity"; sectionId: string; capacityPerDay: number }
  | { type: "approveReport"; reportId: string }
  | { type: "rejectReport"; reportId: string; reason: string }
  | { type: "editReport"; reportId: string; template: string }
  | { type: "invoiceSent"; orderId: string; milestoneId: string; at: string; reminder: boolean }
  | { type: "receiptReverse"; orderId: string; milestoneId: string }
  | { type: "receipt"; orderId: string; milestoneId: string; amountMinor: number; receivedAt: string; reference: string }
  | { type: "updateBuyer"; buyerId: string; patch: Partial<Omit<Buyer, "id" | "crm">> }
  | { type: "addBuyer"; buyer: Buyer }
  | { type: "addLead"; lead: Lead }
  | { type: "moveLead"; leadId: string; to: LeadStage; reason?: string }
  | { type: "convertLead"; leadId: string; buyerId: string }
  | { type: "addTask"; on: CrmRef; task: CrmTask }
  | { type: "toggleTask"; on: CrmRef; taskId: string }
  | { type: "addMessage"; on: CrmRef; message: CrmMessage }
  | { type: "saveContact"; on: CrmRef; contact: Contact }
  | { type: "addVendor"; vendor: Vendor }
  | { type: "updateVendor"; vendorId: string; patch: Partial<Omit<Vendor, "id">> }
  | { type: "inviteMember"; member: Member }
  | { type: "updateMember"; memberId: string; patch: Partial<Pick<Member, "name" | "contact" | "photo">> }
  | { type: "addIssue"; issue: Issue }
  | { type: "resolveIssue"; issueId: string }
  | { type: "setChannels"; buyerId: string; channels: Channel[] }
  | { type: "deliveryTick" }
  | { type: "linkAccount"; provider: ProviderId; label: string; detail: string }
  | { type: "unlinkAccount"; id: string }
  | { type: "saveFlow"; flow: Flow }
  | { type: "toggleFlow"; id: string; on: boolean }
  | { type: "deleteFlow"; id: string }
  | { type: "testFlow"; id: string }
  | { type: "addRecipe"; recipeId: string; accountId: string }
  | { type: "deliveryRetry"; id: string }
  | { type: "crmRule"; rule: CrmRuleId; on: boolean }
  | { type: "crmRun" }
  | { type: "crmDismiss"; key: string }
  | { type: "readNotifications" };

const ACTOR = "Musab Iftikhar";
/** Runs the automations that listen for an event, with allow-listed facts only. */
function fireFlows(s: AppData, topic: string, id: string, key: string): AppData {
  const at = nowIso(), ctx = contextFor(s, topic, id, at);
  return ctx ? { ...s, links: runFlows(s.links, topic, key, ctx, at) } : s;
}
export const nowIso = () => {
  const d = new Date();
  return `${TODAY}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const log = (o: Order, type: string, text: string, actor = ACTOR): Order => ({
  ...o, events: [...o.events, { seq: o.events.length + 1, at: nowIso(), type, text, actor }],
});
const STATUS_TEXT: Record<OrderStatus, string> = {
  draft: "Draft", confirmed: "Confirmed", in_production: "Production started", ready_to_ship: "Ready to ship",
  shipped: "Shipped", closed: "Closed", on_hold: "Put on hold", cancelled: "Cancelled",
};
const editOrder = (s: AppData, id: string, fn: (o: Order) => Order): AppData => ({
  ...s, orders: s.orders.map((o) => (o.id === id ? fn(o) : o)),
});

const editCrm = (s: AppData, on: CrmRef, fn: (c: CrmRecord) => CrmRecord): AppData =>
  on.kind === "lead"
    ? { ...s, leads: s.leads.map((l) => (l.id === on.id ? { ...l, crm: fn(l.crm) } : l)) }
    : { ...s, buyers: s.buyers.map((b) => (b.id === on.id ? { ...b, crm: fn(b.crm) } : b)) };

export function reduce(s: AppData, a: Action): AppData {
  switch (a.type) {
    case "createOrder": {
      if (s.orders.some((o) => o.id === a.id)) return s;
      const { lotSize, ...o } = a.order;
      const n = Math.max(...s.orders.map((x) => Number(x.code.slice(-4)))) + 1;
      const order: Order = {
        ...o, id: a.id, code: `EX-2027-${String(n).padStart(4, "0")}`, status: "draft", promisedShipDate: null,
        lots: makeLots(a.id, o.templateId, splitIntoLots(o.quantity, lotSize)),
        milestones: buildMilestones(o.paymentTerms, o.quantity * o.unitPriceMinor, TODAY, o.requestedShipDate, a.id),
        events: [],
      };
      return { ...s, orders: [log(order, "order.created", `Order created from ${o.buyerPoNo}`), ...s.orders] };
    }
    case "setStatus":
      return editOrder(s, a.orderId, (o) => {
        if (!canTransition(o.status, a.to)) return o;
        if (a.to === "ready_to_ship" && !allLotsDone(o)) return o;
        let next: Order = { ...o, status: a.to };
        if (a.to === "confirmed") {
          const lots = o.lots.length ? o.lots : makeLots(o.id, o.templateId, splitIntoLots(o.quantity, 500));
          next = { ...next, lots };
          next.promisedShipDate = computePromise(next, templateById(o.templateId), { ...s, load: activeLoad(s.orders), today: TODAY }).p85;
          return log(next, "order.confirmed", `Confirmed and split into ${lots.length} lots`);
        }
        return log(next, "order.status_changed", `${STATUS_TEXT[a.to]}${a.reason ? `: ${a.reason}` : ""}`);
      });
    case "progress": {
      const order = s.orders.find((o) => o.id === a.orderId);
      const lot = order?.lots.find((l) => l.id === a.lotId);
      if (!order || !lot || !["confirmed", "in_production"].includes(order.status)) return s;
      const r = applyProgress(lot, a.code, a.done, a.rejected);
      if ("error" in r) return s;
      const label = `Lot ${lot.lotNo}: ${stageName(a.code)}`;
      let next: Order = { ...order, lots: order.lots.map((l) => (l.id === lot.id ? r.lot : l)) };
      if (next.status === "confirmed") next = log({ ...next, status: "in_production" }, "order.status_changed", STATUS_TEXT.in_production);
      const stage = r.lot.stages.find((x) => x.code === a.code)!;
      next = log(next, r.completed ? "lot.stage_completed" : "lot.stage_progress",
        r.completed ? `${label} finished, ${num(stage.qtyDone)} good` : `${label}, +${num(a.done)} done${a.rejected ? `, ${a.rejected} rejected` : ""}`, a.actor);
      if (allLotsDone(next)) next = log({ ...next, status: "ready_to_ship" }, "order.status_changed", "All lots packed, ready to ship");

      let out = editOrder(s, order.id, () => next);
      out = { ...out, dailyOutput: out.dailyOutput.map((d, i, all) => (i === all.length - 1 ? { ...d, qty: d.qty + a.done } : d)) };

      // F-AI-01 / F-AI-02: a finished stage drafts a buyer report, following the buyer's report mode.
      const buyer = s.buyers.find((b) => b.id === order.buyerId);
      if (r.completed && buyer && buyer.reportMode !== "digest_only") {
        const auto = buyer.reportMode === "auto_send";
        const report: Report = {
          id: `r-${order.id}-${next.events.length}`, orderId: order.id, buyerId: buyer.id, kind: "stage",
          trigger: `Lot ${lot.lotNo} finished ${stageName(a.code).toLowerCase()}`, createdAt: nowIso(), status: auto ? "sent" : "pending_approval",
          template: "Hello,\n\n{{stage}} is finished for lot {{lotNo}} of your order {{po}}. {{qtyDone}} pieces passed this stage.\n\nMusab Industries",
          facts: { stage: stageName(a.code), lotNo: String(lot.lotNo), po: order.buyerPoNo, qtyDone: num(stage.qtyDone), totalQty: num(order.quantity) },
        };
        out = {
          ...out, reports: [report, ...out.reports],
          notifications: [{ id: `n-${report.id}`, title: auto ? "Report sent" : "Report waiting for approval", body: `${buyer.name}, ${order.code}`, href: "/reports?tab=buyer", at: nowIso(), read: false }, ...out.notifications],
        };
      }
      if (r.completed && buyer && buyer.reportMode === "auto_send") {
        const rid = `r-${order.id}-${next.events.length}`;
        out = { ...out, delivery: enqueueReport(out, rid, nowIso()) };
        out = fireFlows(out, "report.approved", rid, `report-${rid}`);
      }
      return out;
    }
    case "assign": {
      const name = a.assignee.type === "vendor" ? s.vendors.find((v) => v.id === a.assignee.id)?.name : s.sections.find((x) => x.id === a.assignee.id)?.name;
      return editOrder(s, a.orderId, (o) => {
        const lots = o.lots.map((l) => (a.lotIds.includes(l.id)
          ? { ...l, stages: l.stages.map((x) => (x.code === a.code && x.status !== "done" ? { ...x, assignee: a.assignee } : x)) } : l));
        return log({ ...o, lots }, "task.assigned", `${stageName(a.code)} for ${a.lotIds.length} ${a.lotIds.length === 1 ? "lot" : "lots"} moved to ${name}`);
      });
    }
    case "approveReport": {
      const names = s.vendors.map((v) => v.name);
      const next = { ...s, reports: s.reports.map((r) => (r.id === a.reportId && r.status === "pending_approval" && !validateReport(r.template, r.facts, names).length ? { ...r, status: "sent" as const } : r)) };
      const queued = { ...next, delivery: enqueueReport(next, a.reportId, nowIso()) };
      const was = s.reports.find((r) => r.id === a.reportId)?.status, now = next.reports.find((r) => r.id === a.reportId)?.status;
      return was === "pending_approval" && now === "sent" ? fireFlows(queued, "report.approved", a.reportId, `report-${a.reportId}`) : queued;
    }
    case "setChannels":
      return { ...s, delivery: { ...s.delivery, prefs: { ...s.delivery.prefs, [a.buyerId]: a.channels } } };
    case "deliveryTick": {
      if (!inFlight(s.delivery)) return s;
      let out: AppData = { ...s, delivery: advance(s, nowIso()) };
      const before = new Map(s.delivery.items.map((d) => [d.id, d.status]));
      for (const d of out.delivery.items) {
        if (before.get(d.id) === d.status) continue;
        if (d.status === "failed") out = fireFlows(out, "delivery.failed", d.id, `delivery-${d.id}-failed-${d.attempts}`);
        else if (d.status === "delivered") out = fireFlows(out, "delivery.delivered", d.id, `delivery-${d.id}-delivered`);
      }
      return out;
    }
    case "linkAccount": {
      const info = provider(a.provider), n = s.links.accounts.filter((x) => x.provider === a.provider).length;
      const acc: LinkedAccount = { id: `acc-${a.provider}-${n + 1}-${s.links.accounts.length}`, provider: a.provider, label: a.label || info.name, status: "connected", detail: a.detail, at: nowIso() };
      return { ...s, links: { ...s.links, accounts: [...s.links.accounts, acc] } };
    }
    case "unlinkAccount":
      if (BUILT_IN.includes(s.links.accounts.find((x) => x.id === a.id)?.provider as never)) return s;   // built in, cannot be removed
      return { ...s, links: { ...s.links, accounts: s.links.accounts.filter((x) => x.id !== a.id), flows: s.links.flows.map((f) => (f.actions.some((x) => x.accountId === a.id) ? { ...f, enabled: false } : f)) } };
    case "saveFlow": {
      const has = s.links.flows.some((f) => f.id === a.flow.id);
      return { ...s, links: { ...s.links, flows: has ? s.links.flows.map((f) => (f.id === a.flow.id ? a.flow : f)) : [...s.links.flows, a.flow] } };
    }
    case "toggleFlow":
      return { ...s, links: { ...s.links, flows: s.links.flows.map((f) => (f.id === a.id ? { ...f, enabled: a.on } : f)) } };
    case "deleteFlow":
      return { ...s, links: { ...s.links, flows: s.links.flows.filter((f) => f.id !== a.id) } };
    case "addRecipe": {
      const r = RECIPES.find((x) => x.id === a.recipeId);
      return r ? { ...s, links: { ...s.links, flows: [...s.links.flows, { id: `flow-${a.recipeId}-${s.links.flows.length}`, enabled: true, ...r.make(a.accountId) }] } } : s;
    }
    case "testFlow": {
      // Runs the rule once with the newest real data, so you see exactly what it would do. Nothing leaves this computer.
      const f = s.links.flows.find((x) => x.id === a.id);
      if (!f) return s;
      const id = f.event === "report.approved" ? s.reports.find((r) => r.status === "sent")?.id : s.delivery.items.find((d) => (f.event === "delivery.failed" ? d.status === "failed" : d.status === "delivered"))?.id;
      const at = nowIso(), ctx = (id && contextFor(s, f.event, id, at)) || sampleContext(f.event);
      // Conditions are skipped for a test, so you always see what the steps would do. The run is labelled, and the rule itself stays as it was.
      const probe = { ...s.links, flows: s.links.flows.map((x) => (x.id === f.id ? { ...x, enabled: true, conditions: [], name: `${x.name} (test)` } : x)) };
      const res = runFlows(probe, f.event, `test-${Date.now()}`, ctx, at, f.id);
      return { ...s, links: { ...s.links, runs: res.runs, sheets: res.sheets } };
    }
    case "deliveryRetry":
      return { ...s, delivery: { ...s.delivery, items: s.delivery.items.map((d) => (d.id === a.id && d.status === "failed" ? { ...d, status: "queued" as const, error: undefined } : d)) } };
    case "rejectReport":
      return { ...s, reports: s.reports.map((r) => (r.id === a.reportId ? { ...r, status: "rejected", rejectReason: a.reason } : r)) };
    case "editReport":
      return { ...s, reports: s.reports.map((r) => (r.id === a.reportId ? { ...r, template: a.template } : r)) };
    case "invoiceSent":
      return editOrder(s, a.orderId, (o) => log({
        ...o, milestones: o.milestones.map((m) => (m.id === a.milestoneId ? (a.reminder ? { ...m, reminders: [...(m.reminders ?? []), a.at] } : { ...m, sentAt: m.sentAt ?? a.at }) : m)),
      }, a.reminder ? "invoice.reminder" : "invoice.sent", a.reminder ? "Payment reminder prepared" : "Invoice prepared to send"));
    case "receiptReverse":
      return editOrder(s, a.orderId, (o) => log({
        ...o, milestones: o.milestones.map((m) => (m.id === a.milestoneId ? { ...m, receipts: m.receipts.slice(0, -1) } : m)),
      }, "payment.reversed", "Last payment taken back (marked unpaid)"));
    case "receipt":
      return editOrder(s, a.orderId, (o) => log({
        ...o, milestones: o.milestones.map((m) => (m.id === a.milestoneId
          ? { ...m, receipts: [...m.receipts, { id: `${m.id}-r${m.receipts.length + 1}`, amountMinor: a.amountMinor, receivedAt: a.receivedAt, reference: a.reference }] } : m)),
      }, "payment.received", `Payment recorded, reference ${a.reference || "not given"}`));
    case "updateBuyer":
      return { ...s, buyers: s.buyers.map((b) => (b.id === a.buyerId ? { ...b, ...a.patch } : b)) };
    case "addBuyer":
      return { ...s, buyers: [a.buyer, ...s.buyers] };
    case "addLead":
      return { ...s, leads: [a.lead, ...s.leads] };
    case "moveLead":
      return { ...s, leads: s.leads.map((l) => (l.id === a.leadId && !l.buyerId ? { ...l, stage: a.to, lostReason: a.to === "lost" ? a.reason : undefined } : l)) };
    case "convertLead": {
      const lead = s.leads.find((l) => l.id === a.leadId);
      if (!lead || lead.buyerId || !canConvert(lead)) return s;
      const buyer: Buyer = {
        id: a.buyerId, name: lead.company, country: lead.country, city: lead.city, address: "", website: "", since: TODAY, favourite: false,
        contactEmail: lead.crm.contacts[0]?.email ?? "", reportMode: "approve_first", disclosure: "private", portalStatus: "none", crm: structuredClone(lead.crm),
      };
      return { ...s, buyers: [buyer, ...s.buyers], leads: s.leads.map((l) => (l.id === lead.id ? { ...l, stage: "won", buyerId: buyer.id } : l)) };
    }
    case "addTask":
      return editCrm(s, a.on, (c) => ({ ...c, tasks: [...c.tasks, a.task] }));
    case "toggleTask":
      return editCrm(s, a.on, (c) => ({ ...c, tasks: c.tasks.map((t) => (t.id === a.taskId ? { ...t, done: !t.done } : t)) }));
    case "addMessage":
      return editCrm(s, a.on, (c) => ({ ...c, messages: [...c.messages, a.message] }));
    case "saveContact":
      return editCrm(s, a.on, (c) => ({ ...c, contacts: c.contacts.some((x) => x.id === a.contact.id) ? c.contacts.map((x) => (x.id === a.contact.id ? a.contact : x)) : [...c.contacts, a.contact] }));
    case "addVendor":
      return { ...s, vendors: [...s.vendors, a.vendor] };
    case "updateVendor":
      return { ...s, vendors: s.vendors.map((v) => (v.id === a.vendorId ? { ...v, ...a.patch } : v)) };
    case "setCapacity":
      return { ...s, sections: s.sections.map((x) => (x.id === a.sectionId ? { ...x, capacityPerDay: Math.max(1, Math.round(a.capacityPerDay)) } : x)) };
    case "inviteMember":
      return { ...s, members: [...s.members, a.member] };
    case "updateMember": {
      // Leads store their owner by name, so a new name has to reach them too.
      const old = s.members.find((m) => m.id === a.memberId)?.name;
      return {
        ...s,
        members: s.members.map((m) => (m.id === a.memberId ? { ...m, ...a.patch } : m)),
        leads: a.patch.name ? s.leads.map((l) => (l.owner === old ? { ...l, owner: a.patch.name! } : l)) : s.leads,
      };
    }
    case "addIssue": {
      const i = a.issue;
      const next = editOrder(s, i.orderId, (o) => log(o, "issue.reported", `Issue reported: ${i.description}`));
      const code = s.orders.find((o) => o.id === i.orderId)?.code ?? "";
      return { ...next, issues: [i, ...s.issues], notifications: [{ id: `n-${i.id}`, title: "New issue", body: `${code}, ${i.description}`, href: "/issues", at: i.reportedAt, read: false }, ...s.notifications] };
    }
    case "resolveIssue":
      return { ...s, issues: s.issues.map((i) => (i.id === a.issueId ? { ...i, status: "resolved" } : i)) };
    case "crmRule":
      return { ...s, crmAuto: { ...s.crmAuto, rules: { ...s.crmAuto.rules, [a.rule]: a.on } } };
    case "crmDismiss":
      return s.crmAuto.dismissed.includes(a.key) ? s : { ...s, crmAuto: { ...s.crmAuto, dismissed: [...s.crmAuto.dismissed, a.key] } };
    case "crmRun": {
      // Safe to repeat: a rule never adds a step that is already open or was added today.
      const items = planAutomation(s, s.crmAuto.rules, TODAY);
      if (!items.length) return s;
      let out = s;
      for (const it of items) out = editCrm(out, it.on, (c) => ({ ...c, tasks: [...c.tasks, it.task] }));
      const at = nowIso();
      return { ...out, crmAuto: { ...out.crmAuto, log: [...items.map((it) => ({ id: it.task.id, at, rule: it.rule, name: it.name, text: it.task.text })), ...out.crmAuto.log] } };
    }
    case "readNotifications":
      return { ...s, notifications: s.notifications.map((n) => ({ ...n, read: true })) };
  }
}

interface AppValue extends AppData {
  dispatch: (a: Action) => void;
  /** Live promise for each active order that has lots. */
  promises: Map<string, Promise_>;
  buyerName: (id: string) => string;
  assigneeName: (a: Assignee) => string;
  /** Demo only: the simulated factory, which records progress every few seconds (F-ADM-04). */
  live: boolean;
  setLive: (on: boolean) => void;
  liveUpdate: { text: string; href: string } | null;
}
const Ctx = createContext<AppValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reduce, undefined, buildDemoData);
  const [live, setLive] = useState(false);
  // The fake delivery provider works through the outbox one step at a time (queued, sent, delivered).
  const flying = inFlight(state.delivery);
  useEffect(() => {
    if (!flying) return;
    const t = setTimeout(() => dispatch({ type: "deliveryTick" }), 1400);
    return () => clearTimeout(t);
  }, [flying, state.delivery]);
  const [liveUpdate, setLiveUpdate] = useState<AppValue["liveUpdate"]>(null);
  // Every update changes the state, which schedules the next one.
  useEffect(() => {
    if (!live) return;
    const t = setTimeout(() => {
      const step = nextStep(state.orders, state.dailyOutput.at(-1)!.qty);
      if (!step) { setLive(false); return; }
      const who = (step.assignee.type === "vendor" ? state.vendors : state.sections).find((x) => x.id === step.assignee.id)?.name ?? "Factory";
      setLiveUpdate({ text: `${who} finished ${num(step.done)} on ${step.code}, lot ${step.lotNo}`, href: `/orders/${step.orderId}` });
      dispatch({ type: "progress", orderId: step.orderId, lotId: step.lotId, code: step.stage, done: step.done, rejected: 0, actor: who });
    }, 2500);
    return () => clearTimeout(t);
  }, [live, state]);
  const value = useMemo<AppValue>(() => {
    const load = activeLoad(state.orders);
    const promises = new Map(
      state.orders.filter((o) => isActive(o) && o.lots.length)
        .map((o) => [o.id, computePromise(o, templateById(o.templateId), { ...state, load, today: TODAY })]),
    );
    return {
      ...state, dispatch, promises, live, setLive, liveUpdate,
      buyerName: (id) => state.buyers.find((b) => b.id === id)?.name ?? "Unknown buyer",
      assigneeName: (a) => (a.type === "vendor" ? state.vendors : state.sections).find((x) => x.id === a.id)?.name ?? "Unassigned",
    };
  }, [state, live, liveUpdate]);
  return <Ctx value={value}>{children}</Ctx>;
}
export function useApp() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp must be used inside AppProvider");
  return v;
}
