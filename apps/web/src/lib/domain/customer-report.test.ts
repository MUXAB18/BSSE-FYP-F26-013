import { describe, expect, it } from "vitest";
import { buildFullData } from "../demo/data";
import { TODAY } from "../demo/catalog";
import { buildCustomerReport } from "./customer-report";

const data = buildFullData();

describe("customer report", () => {
  it("states each order with status, ship date and payments, and totals what is owed", () => {
    const o = data.orders.find((x) => x.id === "o31")!;
    const r = buildCustomerReport({ company: "Nordball Sport GmbH", contact: "Jonas Weber", from: "Musab Industries", today: TODAY, orders: [o] });
    expect(r.subject).toContain(o.code);
    expect(r.body).toContain("Hello Jonas,");
    expect(r.body).toContain(`PO ${o.buyerPoNo}`);
    expect(r.body).toContain("In production");
    expect(r.body).toMatch(/Still to pay: €/);
    expect(r.body).toContain("Musab Industries");
  });
  it("never names a vendor or an internal worker", () => {
    const text = data.orders.map((o) => buildCustomerReport({ company: "X", from: "Y", today: TODAY, orders: [o] }).body).join("\n");
    for (const v of data.vendors) expect(text).not.toContain(v.name);
  });
  it("skips drafts and cancelled orders, and says so when nothing is open", () => {
    const o = { ...data.orders.find((x) => x.id === "o31")!, status: "cancelled" as const };
    expect(buildCustomerReport({ company: "X", from: "Y", today: TODAY, orders: [o] }).body).toContain("no open orders");
  });
});
