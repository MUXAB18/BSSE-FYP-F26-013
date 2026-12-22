import { manualLinks } from "./delivery";
import { describe, expect, it } from "vitest";
import { buildDemoData, buildFullData, makeLots } from "../demo/data";
import { templateById, templates, TODAY, vendors, sections } from "../demo/catalog";
import { activeLoad, addWorkingDays, classifyRisk, computePromise } from "./dpe";
import { extractOrder } from "./intake";
import { applyProgress, canTransition, ORDER_TRANSITIONS, producedPct, splitIntoLots } from "./orders";
import { buildMilestones, milestoneStatus, orderTotal } from "./payments";
import { agingBucket, daysToPay, invoiceCode, invoiceStatus, reminderDue } from "./invoices";
import { validateReport } from "./reports";
import { buildChain, firstBroken } from "./trace";
import { toCsv } from "../csv";
import { reduce, type Action } from "../store";
import { canConvert, scoreLead } from "./leads";
import { agendaItems, toIcs } from "./agenda";
import { orderBook, productMix, rejectsByStage } from "./insights";
import { mostBy, quotePlans } from "./planner";
import { nextStep } from "./simulate";
import { buyerView, enqueueReport, inFlight, planDeliveries } from "./delivery";
import { customerHealth, defaultRules, draftErrors, draftText, leadDraftGaps, planAutomation, readLeadText, suggestions } from "./crm-ai";
import type { AppData, Order, OrderStatus } from "../types";

const data = buildFullData();
const order = (id: string) => data.orders.find((o) => o.id === id)!;
const promise = (o: Order, over = {}) =>
  computePromise(o, templateById(o.templateId), { vendors, sections, issues: [], load: new Map(), today: TODAY, ...over });

describe("orders", () => {
  it("splits so lots add up to the quantity", () => {
    expect(splitIntoLots(5000, 500)).toHaveLength(10);
    expect(splitIntoLots(5200, 500).at(-1)).toBe(200);
    expect(splitIntoLots(100, 0)).toEqual([]);
  });
  it("allows only the documented transitions", () => {
    const all = Object.keys(ORDER_TRANSITIONS) as OrderStatus[];
    const allowed = all.flatMap((a) => all.filter((b) => canTransition(a, b)).map((b) => `${a}>${b}`));
    expect(allowed.sort()).toEqual([
      "confirmed>cancelled", "confirmed>in_production", "confirmed>on_hold", "draft>cancelled", "draft>confirmed",
      "in_production>on_hold", "in_production>ready_to_ship", "on_hold>in_production", "ready_to_ship>shipped", "shipped>closed",
    ]);
  });
  it("never lets done + rejected exceed qty in, and passes good pieces on", () => {
    const [lot] = makeLots("t", "fb-hand", [100]);
    expect(applyProgress(lot, "MATERIAL", 99, 2)).toHaveProperty("error");
    expect(applyProgress(lot, "CUTTING", 1, 0)).toHaveProperty("error");
    expect(applyProgress(lot, "MATERIAL", -1, 5)).toHaveProperty("error");
    const r = applyProgress(lot, "MATERIAL", 97, 3);
    if ("error" in r) throw new Error(r.error);
    expect(r.completed).toBe(true);
    expect(r.lot.stages[1].qtyIn).toBe(97);
  });
  it("demo data keeps the quantity invariant", () => {
    for (const o of data.orders) for (const l of o.lots) for (const s of l.stages) expect(s.qtyDone + s.qtyRejected).toBeLessThanOrEqual(s.qtyIn);
    expect(producedPct(order("o27"))).toBe(100);
    expect(producedPct(order("o38"))).toBe(0);
  });
});

describe("payments", () => {
  it("milestones add up and report their status", () => {
    const ms = buildMilestones("TT 30/70", 100_001, "2027-01-01", "2027-02-12", "x");
    expect(ms[0].amountMinor + ms[1].amountMinor).toBe(100_001);
    expect(milestoneStatus(ms[0], TODAY)).toBe("overdue");
    expect(milestoneStatus(ms[1], TODAY)).toBe("due");
    const part = { ...ms[1], receipts: [{ id: "r", amountMinor: 10, receivedAt: TODAY, reference: "" }] };
    expect(milestoneStatus(part, TODAY)).toBe("partially_paid");
    for (const o of data.orders) expect(orderTotal(o)).toBe(o.quantity * o.unitPriceMinor);
  });
});

describe("delivery promise", () => {
  it("skips Sundays", () => expect(addWorkingDays("2027-02-13", 1)).toBe("2027-02-15"));
  it("classifies risk", () => {
    expect(classifyRisk("2027-03-01", "2027-03-04", "2027-03-05", TODAY)).toBe("on_track");
    expect(classifyRisk("2027-03-01", "2027-03-04", "2027-03-02", TODAY)).toBe("at_risk");
    expect(classifyRisk("2027-03-01", "2027-03-04", "2027-02-27", TODAY)).toBe("late");
  });
  it("a slower vendor pushes the date out and is named as the cause", () => {
    const o = order("o31");
    const fast = promise(o, { vendors: vendors.map((v) => ({ ...v, rateRatio: 1 })) });
    const slow = promise(o);
    expect(slow.p50 > fast.p50).toBe(true);
    expect(slow.critical?.assignee.id).toBe("v-rehman");
  });
  it("shared capacity and open issues add time", () => {
    const o = order("o33");
    const base = promise(o).p50;
    expect(promise(o, { load: new Map([["vendor:v-bilal", 4]]) }).p50 > base).toBe(true);
    const issue = { ...data.issues[0], orderId: "o33", delayDays: 5 };
    expect(promise(o, { issues: [issue] }).p50 > base).toBe(true);
  });
  it("demo data covers all three risk states", () => {
    const load = activeLoad(data.orders);
    const mix = data.orders.filter((o) => o.lots.length && !["shipped", "closed"].includes(o.status))
      .map((o) => { const p = promise(o, { load, issues: data.issues }); return [o.code, p.p50, p.p85, o.promisedShipDate, p.risk, p.critical?.stageCode, producedPct(o)].join(" "); });
    if (process.env.SHOW) console.log(mix.join("\n"));
    expect(new Set(mix.map((m) => m.split(" ")[4])).size).toBe(3);
  });
});

describe("report guardrail", () => {
  const facts = { qty: "480", po: "NB-1" };
  it("accepts numbers that come from facts", () => expect(validateReport("{{qty}} balls on {{po}}", facts, [])).toEqual([]));
  it("rejects typed numbers, unknown facts and vendor names", () => {
    expect(validateReport("500 balls", facts, [])).toHaveLength(1);
    expect(validateReport("۵۰۰ balls", facts, [])).toHaveLength(1);
    expect(validateReport("{{nope}}", facts, [])).toHaveLength(1);
    expect(validateReport("at ZZ_SECRET_VENDOR", facts, ["ZZ_Secret_Vendor"])).toHaveLength(1);
  });
  it("seeded stage reports match the real lot data", () => {
    for (const r of data.reports.filter((x) => x.kind === "stage")) {
      const o = order(r.orderId);
      const i = templateById(o.templateId).stages.findIndex((t) => t.name === r.facts.stage);
      const s = o.lots[Number(r.facts.lotNo) - 1].stages[i];
      expect(s.status).toBe("done");
      expect(r.facts.qtyDone).toBe(String(s.qtyDone));
    }
  });
  it("every seeded report passes and leaks no vendor", () => {
    for (const r of data.reports) expect(validateReport(r.template, r.facts, vendors.map((v) => v.name))).toEqual([]);
  });
});

describe("trace chain", () => {
  it("verifies, and fails at the edited, removed or reordered event", async () => {
    const ev = order("o31").events;
    const h = await buildChain(ev);
    expect(await firstBroken(ev, h)).toBeNull();
    expect(await firstBroken(ev.map((e) => (e.seq === 3 ? { ...e, text: "x" } : e)), h)).toBe(3);
    expect(await firstBroken(ev.slice(0, -1), h)).not.toBeNull();
    expect(await firstBroken([ev[1], ev[0], ...ev.slice(2)], h)).not.toBeNull();
  });
});

describe("order intake", () => {
  it("reads a typical message", () => {
    const d = extractOrder("Hi, PO NB-88120: need 3,500 hand stitched balls by 20 March, €9.40 each FOB", TODAY);
    expect(d.buyerPoNo?.value).toBe("NB-88120");
    expect(d.quantity?.value).toBe(3500);
    expect(d.unitPrice?.value).toBe(9.4);
    expect(d.currency?.value).toBe("EUR");
    expect(d.requestedShipDate?.value).toBe("2027-03-20");
    expect(d.templateId?.value).toBe("fb-hand");
    expect(d.incoterm?.value).toBe("FOB");
  });
});

describe("app actions", () => {
  const run = (s: AppData, ...a: Action[]) => a.reduce(reduce, s);
  it("a finished stage logs an event and drafts a report by the buyer's mode", () => {
    const o = order("o31");
    const lot = o.lots[0];
    const s = lot.stages[5];
    const act: Action = { type: "progress", orderId: o.id, lotId: lot.id, code: s.code, done: s.qtyIn - s.qtyDone - s.qtyRejected, rejected: 0 };
    const next = run(data, act);
    expect(next.reports[0].status).toBe("pending_approval");
    expect(validateReport(next.reports[0].template, next.reports[0].facts, vendors.map((v) => v.name))).toEqual([]);
    expect(next.orders.find((x) => x.id === o.id)!.events.length).toBe(o.events.length + 1);
    const auto = run(data, { type: "updateBuyer", buyerId: o.buyerId, patch: { reportMode: "auto_send" } }, act);
    expect(auto.reports[0].status).toBe("sent");
    const digest = run(data, { type: "updateBuyer", buyerId: o.buyerId, patch: { reportMode: "digest_only" } }, act);
    expect(digest.reports.length).toBe(data.reports.length);
  });
  it("confirming a draft makes lots and a promise date", () => {
    const o = run(data, { type: "setStatus", orderId: "o39", to: "confirmed" }).orders.find((x) => x.id === "o39")!;
    expect(o.lots.reduce((t, l) => t + l.quantity, 0)).toBe(o.quantity);
    expect(o.promisedShipDate! > TODAY).toBe(true);
  });
  it("a report with a typed number cannot be sent", () => {
    const s = run(data, { type: "editReport", reportId: "r1", template: "500 balls" }, { type: "approveReport", reportId: "r1" });
    expect(s.reports.find((r) => r.id === "r1")!.status).toBe("pending_approval");
  });
  it("only a quoted lead becomes a customer, once, with its data", () => {
    const early = run(data, { type: "convertLead", leadId: "l4", buyerId: "x" });
    expect(early.buyers.length).toBe(data.buyers.length);
    const won = run(data, { type: "convertLead", leadId: "l1", buyerId: "x" }, { type: "convertLead", leadId: "l1", buyerId: "y" });
    expect(won.buyers.length).toBe(data.buyers.length + 1);
    expect(won.buyers[0].crm).toEqual(data.leads[0].crm);
    expect(won.leads[0]).toMatchObject({ stage: "won", buyerId: "x" });
    expect(canConvert(won.leads[0])).toBe(false);
  });
  it("lead score is the sum of its reasons and stays within 100", () => {
    for (const l of data.leads) {
      const s = scoreLead(l, TODAY);
      expect(s.reasons.reduce((t, r) => t + r.points, 0)).toBe(s.score);
      expect(s.reasons.reduce((t, r) => t + r.max, 0)).toBe(100);
    }
  });
  it("CSV neutralises spreadsheet formulas and escapes quotes", () => {
    expect(toCsv([["=1+1", 'a"b']])).toBe(`"'=1+1","a""b"`);
  });
});

describe("order planner", () => {
  const ctx = { ...data, today: TODAY };
  it("gives later dates for bigger orders and lists the quickest plan first", () => {
    const small = quotePlans({ templateId: "fb-hand", quantity: 1000, shipDate: "2027-04-01" }, ctx);
    const big = quotePlans({ templateId: "fb-hand", quantity: 20000, shipDate: "2027-04-01" }, ctx);
    expect(small.map((p) => p.key).sort()).toEqual(["mix", "own", "vendors"]);
    expect(small[0].promise.p85 <= small.at(-1)!.promise.p85).toBe(true);
    expect(big[0].promise.p85 > small[0].promise.p85).toBe(true);
  });
  it("finds the most that fits by a date", () => {
    const most = mostBy("fb-hand", "2027-04-01", ctx);
    expect(most).toBeGreaterThan(0);
    expect(quotePlans({ templateId: "fb-hand", quantity: most, shipDate: "2027-04-01" }, ctx)[0].promise.p85 <= "2027-04-01").toBe(true);
    expect(quotePlans({ templateId: "fb-hand", quantity: most + 500, shipDate: "2027-04-01" }, ctx)[0].promise.p85 > "2027-04-01").toBe(true);
    expect(mostBy("fb-hand", "2027-02-11", ctx)).toBe(0);
  });
});

describe("calendar, insights and simulator", () => {
  it("sorts dated items and escapes calendar text", () => {
    const items = agendaItems(data);
    expect(items.map((i) => i.date)).toEqual(items.map((i) => i.date).sort());
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    const ics = toIcs([{ key: "k", date: "2027-03-01", text: "Call; then, send", detail: "a\nb", kind: "lead", href: "/" }], TODAY);
    expect(ics).toContain("SUMMARY:Call\\; then\\, send\r\n");
    expect(ics).toContain("DTSTART;VALUE=DATE:20270301\r\n");
  });
  it("keeps currencies apart and counts every live order once", () => {
    const liveOrders = data.orders.filter((o) => o.status !== "draft");
    const n = (["USD", "EUR", "GBP"] as const).reduce((t, c) => t + orderBook(data.orders, c).reduce((a, r) => a + r.orders, 0), 0);
    expect(n).toBe(liveOrders.length);
    expect(productMix(data.orders).reduce((t, p) => t + p.qty, 0)).toBe(liveOrders.reduce((t, o) => t + o.quantity, 0));
    expect(rejectsByStage(data.orders).every((r) => r.pct >= 0 && r.pct <= 100)).toBe(true);
  });
  it("simulates only progress that the store accepts", () => {
    let s = data;
    for (let i = 0; i < 400; i++) {
      const step = nextStep(s.orders, s.dailyOutput.at(-1)!.qty);
      if (!step) break;
      const before = s;
      s = reduce(s, { type: "progress", orderId: step.orderId, lotId: step.lotId, code: step.stage, done: step.done, rejected: 0 });
      expect(s).not.toBe(before);
    }
  });
  it("delays the promise when an issue is reported", () => {
    const before = promise(order("o33"), { issues: [] }).p50;
    const s = reduce(data, { type: "addIssue", issue: { id: "x", orderId: "o33", kind: "machine", severity: "high", description: "Press down", delayDays: 4, reportedBy: "A", reportedAt: TODAY, status: "open" } });
    expect(promise(order("o33"), { issues: s.issues }).p50 > before).toBe(true);
    expect(s.notifications[0].href).toBe("/issues");
  });
});

describe("starting data", () => {
  it("has one running and one completed order, with nothing pointing at missing records", () => {
    const d = buildDemoData();
    expect(d.orders.map((o) => o.status).sort()).toEqual(["closed", "in_production"]);
    const line = new Set(templates.map((t) => t.id));
    expect([...d.orders, ...d.leads].every((x) => line.has(x.templateId))).toBe(true);
    expect(d.sections.some((s) => s.id === "s-metal")).toBe(false);
    const orders = new Set(d.orders.map((o) => o.id)), buyers = new Set(d.buyers.map((b) => b.id)), who = new Set([...d.vendors, ...d.sections].map((x) => x.id));
    expect([...d.issues, ...d.reports].every((x) => orders.has(x.orderId))).toBe(true);
    expect(d.orders.every((o) => buyers.has(o.buyerId) && o.lots.every((l) => l.stages.every((s) => who.has(s.assignee.id))))).toBe(true);
  });
});

describe("CRM assistant (F-CRM-05 to F-CRM-09)", () => {
  const input = { leads: data.leads, buyers: data.buyers, orders: data.orders };
  it("suggests actions, most urgent first, and every draft passes the report checks", () => {
    const list = suggestions(input, TODAY);
    expect(list.length).toBeGreaterThan(0);
    expect(list.map((s) => s.priority)).toEqual([...list.map((s) => s.priority)].sort((a, b) => b - a));
    const vendorNames = data.vendors.map((v) => v.name);
    for (const s of list) if (s.draft) expect(draftErrors(s.draft, vendorNames), s.key).toEqual([]);
  });
  it("chases a quote that has had no answer, with the numbers filled in by code", () => {
    const base = data.leads.find((x) => x.id === "l1")!;
    const l = { ...base, crm: { ...base.crm, messages: [{ id: "q", at: "2027-02-04T09:30", from: "us" as const, channel: "Email" as const, text: "quote" }] } };
    const s = suggestions({ ...input, leads: [l] }, TODAY).find((x) => x.key === "quote:l1")!;
    expect(draftText(s.draft!)).toContain("6,000 pieces");
  });
  it("leaves no number typed into a template", () => {
    for (const s of suggestions(input, TODAY)) if (s.draft) expect(s.draft.template).not.toMatch(/\d/);
  });
  it("automations add each step once", () => {
    const rules = { ...defaultRules(), payment_overdue: true };
    const first = planAutomation(input, rules, TODAY);
    expect(first.length).toBeGreaterThan(0);
    const after = reduce(reduce({ ...data, crmAuto: { ...data.crmAuto, rules } }, { type: "crmRun" }), { type: "crmRun" });
    expect(after.crmAuto.log).toHaveLength(first.length);
    expect(planAutomation(after, rules, TODAY)).toEqual([]);
  });
  it("a switched-off rule does nothing", () => {
    const off = { new_lead: false, unanswered: false, quiet_lead: false, quote_chase: false, payment_overdue: false };
    expect(planAutomation(input, off, TODAY)).toEqual([]);
  });
  it("customer health parts add up to the score", () => {
    for (const b of data.buyers) {
      const h = customerHealth(b, data, TODAY);
      expect(h.reasons.reduce((t, r) => t + r.points, 0)).toBe(h.score);
      expect(h.score).toBeLessThanOrEqual(100);
    }
  });
  it("reads a pasted message into a lead draft and reports what is missing", () => {
    const d = readLeadText("Hi, I'm Mia Harrington from Southern Cross Kits in Australia. Do you make sublimated rugby kits, 1,500 pieces? mia@sckits.example");
    expect(d).toMatchObject({ email: "mia@sckits.example", quantity: 1500, country: "Australia", templateId: "garment" });
    expect(d.company).toContain("Southern Cross Kits");
    expect(leadDraftGaps(d)).toEqual([]);
    expect(leadDraftGaps(readLeadText("hello"))).toEqual(["company name", "email or phone", "quantity"]);
  });
});

describe("report delivery (F-AI-04, F-NTF-04)", () => {
  const settle = (st: AppData) => { let x = st; for (let i = 0; i < 5; i++) x = reduce(x, { type: "deliveryTick" }); return x; };
  it("approving a report queues one message per channel, once", () => {
    const base = { ...data, delivery: { ...data.delivery, items: [] } };
    const a = reduce(base, { type: "approveReport", reportId: "r1" });
    const n = a.delivery.prefs["b-nord"].length;
    expect(a.delivery.items.filter((d) => d.reportId === "r1")).toHaveLength(n);
    expect(reduce(a, { type: "approveReport", reportId: "r1" }).delivery.items).toHaveLength(n);
    expect(enqueueReport(a, "r1", "x").items).toHaveLength(n);
  });
  it("every message passes the report checks and carries the tracking link", () => {
    for (const d of data.delivery.items) { expect(d.text).toContain("/track/trk-"); expect(d.error).toBeUndefined(); }
  });
  it("moves through the outbox and stops when nothing is in flight", () => {
    const a = reduce({ ...data, delivery: { ...data.delivery, items: [] } }, { type: "approveReport", reportId: "r1" });
    expect(inFlight(a.delivery)).toBe(true);
    const done = settle(a);
    expect(inFlight(done.delivery)).toBe(false);
    expect(done.delivery.items.filter((d) => d.reportId === "r1").every((d) => d.status === "delivered" || d.status === "failed")).toBe(true);
  });
  it("a failed WhatsApp falls back to email and a retry re-queues it", () => {
    const nord = { ...data.buyers.find((b) => b.id === "b-nord")!, crm: { ...data.buyers[0].crm, contacts: [{ ...data.buyers[0].crm.contacts[0], phone: "" }] } };
    const s0 = { ...data, buyers: data.buyers.map((b) => (b.id === "b-nord" ? nord : b)), delivery: { prefs: { "b-nord": ["whatsapp" as const] }, items: [] } };
    const s1 = settle(reduce(s0, { type: "approveReport", reportId: "r1" }));
    const items = s1.delivery.items.filter((d) => d.reportId === "r1");
    expect(items.find((d) => d.channel === "whatsapp")).toMatchObject({ status: "failed", error: expect.stringContaining("phone") });
    expect(items.find((d) => d.channel === "email")).toMatchObject({ status: "delivered", fallbackFor: "whatsapp" });
    expect(reduce(s1, { type: "deliveryRetry", id: "d-r1-whatsapp" }).delivery.items.find((d) => d.id === "d-r1-whatsapp")!.status).toBe("queued");
  });
  it("holds back a message that names a vendor", () => {
    const o = order("o31"), b = data.buyers.find((x) => x.id === o.buyerId)!;
    const bad = { ...data.reports[0], template: "Stitched by Rehman Stitching Centre. {{stage}} done." };
    expect(planDeliveries(bad, b, o, ["email"], data.vendors.map((v) => v.name), "t")[0].status).toBe("failed");
  });
  it("the customer view never carries vendors, workers or prices", () => {
    for (const o of data.orders) {
      const json = JSON.stringify(buyerView(o, data.reports));
      for (const v of data.vendors) expect(json).not.toContain(v.name);
      expect(json).not.toMatch(/assignee|unitPrice|milestone|vendor/i);
    }
  });
});

describe("send-it-yourself links", () => {
  it("opens Gmail and the mail app with the message filled in", () => {
    const l = manualLinks("email", "orders@nordball.example", "Lot 3 is packed\n\nTrack: https://x/y?a=1&b=2");
    expect(l.map((x) => x.label)).toEqual(["Open in Gmail", "Mail app"]);
    const u = new URL(l[0]!.href);
    expect(u.host).toBe("mail.google.com");
    expect(u.searchParams.get("to")).toBe("orders@nordball.example");
    expect(u.searchParams.get("su")).toBe("Lot 3 is packed");
    expect(u.searchParams.get("body")).toContain("a=1&b=2");
    expect(l[1]!.href.startsWith("mailto:orders%40nordball.example?subject=")).toBe(true);
  });
  it("opens WhatsApp for a phone number, and offers nothing when the address is missing or wrong", () => {
    expect(manualLinks("whatsapp", "+92 300 1234567", "Hi & bye")[0]!.href).toBe("https://wa.me/923001234567?text=Hi%20%26%20bye");
    expect(manualLinks("whatsapp", "", "x")).toEqual([]);
    expect(manualLinks("email", "not an email", "x")).toEqual([]);
    expect(manualLinks("portal", "Customer portal", "x")).toEqual([]);
  });
});

describe("invoices", () => {
  const mk = (over: Partial<ReturnType<typeof buildMilestones>[number]> = {}) => ({ ...buildMilestones("TT 30/70", 100_000, "2027-01-01", "2027-02-01", "x")[1], ...over });
  it("moves from draft to sent to due today to overdue", () => {
    expect(invoiceStatus(mk(), "2027-01-10").status).toBe("draft");
    expect(invoiceStatus(mk({ sentAt: "2027-01-05" }), "2027-01-10").status).toBe("sent");
    expect(invoiceStatus(mk({ sentAt: "2027-01-05" }), "2027-02-01").status).toBe("due_today");
    expect(invoiceStatus(mk({ sentAt: "2027-01-05" }), "2027-02-11")).toEqual({ status: "overdue", days: 10 });
  });
  it("shows part and full payment, and lateness wins over a part-payment", () => {
    const part = { id: "r", amountMinor: 1000, receivedAt: "2027-02-03", reference: "" };
    expect(invoiceStatus(mk({ receipts: [part] }), "2027-01-20").status).toBe("partially_paid");
    expect(invoiceStatus(mk({ receipts: [part] }), "2027-02-05").status).toBe("overdue");
    expect(invoiceStatus(mk({ receipts: [{ ...part, amountMinor: 70_000 }] }), "2027-02-05").status).toBe("paid");
  });
  it("sends a reminder only when late or due and none went out within 7 days", () => {
    expect(reminderDue(mk({ sentAt: "2027-01-05" }), "2027-01-20")).toBe(false);
    expect(reminderDue(mk({ sentAt: "2027-01-05" }), "2027-02-12")).toBe(true);
    expect(reminderDue(mk({ sentAt: "2027-01-05", reminders: ["2027-02-10"] }), "2027-02-12")).toBe(false);
    expect(reminderDue(mk({ sentAt: "2027-01-05", reminders: ["2027-02-10"] }), "2027-02-17")).toBe(true);
  });
  it("buckets lateness and counts days to pay", () => {
    expect(["2027-02-01", "2027-02-02", "2027-03-04", "2027-04-03"].map((t) => agingBucket(mk(), t))).toEqual([0, 1, 2, 3]);
    const o = buildDemoData().orders.find((x) => x.milestones.some((m) => m.receipts.length))!;
    const m = o.milestones.find((x) => x.receipts.length && invoiceStatus(x, TODAY).status === "paid");
    expect(invoiceCode(o, o.milestones[0])).toMatch(/^INV-2027-\d{4}-01$/);
    if (m) expect(daysToPay(o, m)).toBeGreaterThanOrEqual(0);
  });
  it("marks unpaid by taking back the last payment", () => {
    const d = buildDemoData();
    const o = d.orders.find((x) => x.milestones.some((m) => invoiceStatus(m, TODAY).status === "paid"))!;
    const m = o.milestones.find((x) => invoiceStatus(x, TODAY).status === "paid")!;
    const n = m.receipts.length;
    const next = reduce(d, { type: "receiptReverse", orderId: o.id, milestoneId: m.id });
    expect(next.orders.find((x) => x.id === o.id)!.milestones.find((x) => x.id === m.id)!.receipts).toHaveLength(n - 1);
  });
  it("notes when an invoice or reminder is prepared", () => {
    const d = buildDemoData();
    const o = d.orders.find((x) => x.milestones.some((m) => invoiceStatus(m, TODAY).status === "draft"))!;
    const m = o.milestones.find((x) => invoiceStatus(x, TODAY).status === "draft")!;
    const a = reduce(d, { type: "invoiceSent", orderId: o.id, milestoneId: m.id, at: `${TODAY}T09:00`, reminder: false });
    const m2 = a.orders.find((x) => x.id === o.id)!.milestones.find((x) => x.id === m.id)!;
    expect(invoiceStatus(m2, TODAY).status).toBe("sent");
    const b = reduce(a, { type: "invoiceSent", orderId: o.id, milestoneId: m.id, at: `${TODAY}T10:00`, reminder: true });
    expect(b.orders.find((x) => x.id === o.id)!.milestones.find((x) => x.id === m.id)!.reminders).toEqual([`${TODAY}T10:00`]);
  });
});
