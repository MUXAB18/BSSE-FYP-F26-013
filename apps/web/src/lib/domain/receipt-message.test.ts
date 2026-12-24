import { describe, expect, it } from "vitest";
import { receiptMessage } from "./invoices";

const order = { code: "EX-1", buyerPoNo: "PO-9", description: "Match ball" };
const p = { code: "INV-1", from: "Exora Exports", owedMinor: 0, money: (n: number) => `€${n / 100}`, date: (d: string) => d };

describe("payment receipt message", () => {
  it("lists what was received and says it is paid in full", () => {
    const m = receiptMessage(order, { label: "Balance 70%", receipts: [{ amountMinor: 3000, receivedAt: "2027-02-10", reference: "Marked as paid" }] }, p);
    expect(m.body).toContain("Total received: €30");
    expect(m.body).toContain("paid in full");
    expect(m.body).not.toContain("Marked as paid");
  });
  it("shows what is still due on a part payment, and asks for payment before any", () => {
    expect(receiptMessage(order, { label: "Deposit", receipts: [{ amountMinor: 1000, receivedAt: "2027-01-01", reference: "TT-7" }] }, { ...p, owedMinor: 500 }).body).toContain("Still due on this invoice: €5");
    const unpaid = receiptMessage(order, { label: "Deposit", receipts: [] }, { ...p, owedMinor: 700, dueDate: "2027-03-01" });
    expect(unpaid.subject).toContain("Payment due");
    expect(unpaid.body).toContain("not yet received");
    expect(unpaid.body).toContain("Amount due: €7");
  });
});
