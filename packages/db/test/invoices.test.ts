import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, tenantClient, type PrismaClient } from "../src";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "../src/testing";

let prisma: PrismaClient;
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

async function seedInvoice(orgId: string, customerId: string, code: string) {
  const db = tenantClient(prisma, orgId);
  const order = await db.order.create({ data: { customerId, code, currency: "EUR" } as never });
  const invoice = await db.invoice.create({ data: { orderId: order.id, seq: 1, label: "Advance 30%", amountMinor: 1_410_000n, currency: "EUR" } as never });
  const receipt = await db.invoiceReceipt.create({ data: { invoiceId: invoice.id, amountMinor: 500_000n, receivedAt: new Date("2027-02-01"), idempotencyKey: "k1" } as never });
  const send = await db.invoiceSend.create({ data: { invoiceId: invoice.id } as never });
  return { order, invoice, receipt, send };
}

describe("invoice tables", () => {
  it("scopes invoices, receipts and sends to the organisation with the tenant client", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await seedInvoice(a.org.id, a.customer.id, "EX-A"); const theirs = await seedInvoice(b.org.id, b.customer.id, "EX-B");
    const db = tenantClient(prisma, a.org.id);
    expect(await db.invoice.count()).toBe(1);
    expect(await db.invoiceReceipt.count()).toBe(1);
    expect(await db.invoiceSend.count()).toBe(1);
    expect(await db.invoice.findUnique({ where: { id: theirs.invoice.id } })).toBeNull();
  });

  it("refuses a zero or negative amount and a repeated invoice number, but lets two companies reuse a key", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const x = await seedInvoice(a.org.id, a.customer.id, "EX-A"); await seedInvoice(b.org.id, b.customer.id, "EX-B");
    const db = tenantClient(prisma, a.org.id);
    await expect(db.invoice.create({ data: { orderId: x.order.id, seq: 2, label: "Zero", amountMinor: 0n, currency: "EUR" } as never })).rejects.toThrow();
    await expect(db.invoice.create({ data: { orderId: x.order.id, seq: 1, label: "Again", amountMinor: 5n, currency: "EUR" } as never })).rejects.toThrow();
    await expect(db.invoiceReceipt.create({ data: { invoiceId: x.invoice.id, amountMinor: 5n, receivedAt: new Date(), idempotencyKey: "k1" } as never })).rejects.toThrow();
    await expect(db.invoiceReceipt.create({ data: { invoiceId: x.invoice.id, amountMinor: -5n, receivedAt: new Date(), idempotencyKey: "k9" } as never })).rejects.toThrow();
  });
});

describe("row-level security on invoices (the second wall)", () => {
  async function asApp<T>(orgId: string | null, fn: (tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0]) => Promise<T>) {
    await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'exora_app_test') THEN CREATE ROLE exora_app_test NOLOGIN; END IF; END $$`);
    await prisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO exora_app_test`);
    return prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE exora_app_test`);
      if (orgId) await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
      return fn(tx);
    });
  }

  it("shows nothing when no organisation is set, and only its own rows when one is", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    await seedInvoice(a.org.id, a.customer.id, "EX-A"); await seedInvoice(b.org.id, b.customer.id, "EX-B");
    expect(await asApp(null, (tx) => tx.invoice.count())).toBe(0);
    expect(await asApp(null, (tx) => tx.invoiceReceipt.count())).toBe(0);
    expect(await asApp(null, (tx) => tx.invoiceSend.count())).toBe(0);
    expect(await asApp(a.org.id, (tx) => tx.invoice.findMany())).toHaveLength(1);
    expect((await asApp(a.org.id, (tx) => tx.invoiceReceipt.findMany()))[0].orgId).toBe(a.org.id);
  });

  it("blocks a payment that names another organisation, even from code that forgot the filter", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B");
    const mine = await seedInvoice(a.org.id, a.customer.id, "EX-A");
    await expect(asApp(b.org.id, (tx) => tx.invoiceReceipt.create({ data: { orgId: b.org.id, invoiceId: mine.invoice.id, amountMinor: 5n, receivedAt: new Date(), idempotencyKey: "z" } }))).rejects.toThrow();
    await expect(asApp(a.org.id, (tx) => tx.invoiceReceipt.create({ data: { orgId: b.org.id, invoiceId: mine.invoice.id, amountMinor: 5n, receivedAt: new Date(), idempotencyKey: "y" } }))).rejects.toThrow();
  });
});
