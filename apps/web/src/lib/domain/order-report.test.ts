import { describe, expect, it } from "vitest";
import { buildFullData } from "../demo/data";
import { isActive } from "./orders";
import { lotPositions, reportable, reportOrder, shipDate, summarise, whereNow } from "./order-report";
import type { Order, Risk } from "../types";

const data = buildFullData();
const none = () => undefined;

describe("order reports", () => {
  it("says where each lot is, and a lot with every stage done is finished", () => {
    const o = data.orders.find((x) => x.status === "in_production")!;
    const lots = lotPositions(o);
    expect(lots).toHaveLength(o.lots.length);
    for (const l of lots) { expect(l.madePct).toBeGreaterThanOrEqual(0); expect(l.madePct).toBeLessThanOrEqual(100); }
    const done: Order = { ...o, lots: o.lots.map((l) => ({ ...l, stages: l.stages.map((s) => ({ ...s, status: "done" as const, qtyIn: l.quantity, qtyDone: l.quantity, qtyRejected: 0 })) })) };
    expect(lotPositions(done).every((l) => l.stage === null && l.madePct === 100)).toBe(true);
    expect(whereNow(done)).toBe("All lots finished");
  });

  it("describes an order by its status when it is not in production", () => {
    const o = data.orders[0]!;
    expect(whereNow({ ...o, status: "shipped" })).toBe("Shipped");
    expect(whereNow({ ...o, status: "ready_to_ship" })).toBe("Ready to ship");
    expect(whereNow({ ...o, status: "on_hold" })).toBe("On hold");
    const inProd = data.orders.find((x) => x.status === "in_production")!;
    expect(whereNow(inProd)).not.toBe("In production");
    expect(whereNow(inProd).length).toBeGreaterThan(0);
  });

  it("summarises a customer's open orders and counts late and at-risk ones", () => {
    const orders = data.orders.filter((o) => o.buyerId === data.orders.find((x) => x.status === "in_production")!.buyerId);
    const open = orders.filter((o) => reportable(o) && isActive(o));
    const risk = (id: string): Risk | undefined => (id === open[0]?.id ? "late" : id === open[1]?.id ? "at_risk" : "on_track");
    const s = summarise(orders, risk);
    expect(s.open).toBe(open.length);
    expect(s.late).toBe(open.length ? 1 : 0);
    expect(s.atRisk).toBe(open.length > 1 ? 1 : 0);
    expect(s.pieces).toBe(open.reduce((t, o) => t + o.quantity, 0));
    expect(s.madePct).toBeGreaterThanOrEqual(0);
    expect(s.madePct).toBeLessThanOrEqual(100);
    expect(s.next?.date).toBe([...open].map(shipDate).sort()[0]);
  });

  it("has nothing to say about a customer with no open orders", () => {
    const s = summarise([], none);
    expect(s).toMatchObject({ open: 0, late: 0, atRisk: 0, madePct: 0, pieces: 0, next: null });
  });

  it("lists the orders that need a look first and leaves out drafts and cancelled ones", () => {
    const risk = (id: string): Risk => (id === data.orders.filter((o) => isActive(o)).at(-1)!.id ? "late" : "on_track");
    const list = reportOrder([{ ...data.orders[0]!, status: "draft" }, { ...data.orders[1]!, status: "cancelled" }, ...data.orders.slice(2)], risk);
    expect(list.every(reportable)).toBe(true);
    expect(list[0]!.id).toBe(data.orders.filter((o) => isActive(o)).at(-1)!.id);
    const firstClosed = list.findIndex((o) => !isActive(o));
    if (firstClosed >= 0) expect(list.slice(firstClosed).every((o) => !isActive(o))).toBe(true);
  });
});
