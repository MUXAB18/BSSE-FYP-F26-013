import { describe, expect, it } from "vitest";
import { buildDemoData, makeLots } from "../demo/data";
import { templateById, TODAY, vendors, sections } from "../demo/catalog";
import { activeLoad, addWorkingDays, classifyRisk, computePromise } from "./dpe";
import { extractOrder } from "./intake";
import { applyProgress, canTransition, ORDER_TRANSITIONS, producedPct, splitIntoLots } from "./orders";
import { buildMilestones, milestoneStatus, orderTotal } from "./payments";
import { validateReport } from "./reports";
import { buildChain, firstBroken } from "./trace";
import { toCsv } from "../csv";
import { reduce, type Action } from "../store";
import { canConvert, scoreLead } from "./leads";
import type { AppData, Order, OrderStatus } from "../types";

const data = buildDemoData();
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
