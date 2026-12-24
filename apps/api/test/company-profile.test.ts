import { createClient } from "@exora/db";
import { resetDb, TEST_DATABASE_URL } from "@exora/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { ClerkVerifier } from "../src/clerk";
import { api, config, type Rig } from "./helpers";

const clerk: ClerkVerifier = {
  verify: async (t) => (t.startsWith("tok-") ? { clerkUserId: `user_${t.slice(4)}`, sessionId: `sess_${t.slice(4)}` } : null),
  profile: async (id) => ({ name: id, email: `${id.replace("user_", "")}@example.test` }),
};

describe("company setup answers", () => {
  let r: Rig, c: ReturnType<typeof api>;
  beforeAll(async () => {
    const prisma = createClient(TEST_DATABASE_URL);
    r = { prisma, app: await createApp(prisma, { ...config, clerk }) };
    c = api(r);
    await resetDb(prisma);
  });
  afterAll(async () => { await r.app.close(); await r.prisma.$disconnect(); });

  const onboard = async (who: string, body: object) => c.call("POST", "/v1/auth/onboard", { token: `tok-${who}`, body });

  it("saves them and gives a new order the steps for that kind of exporter", async () => {
    const made = await onboard("sam", { orgName: "Sam Surgical", exporterType: "surgical_instruments", usualOrderQty: 200, largestOrderQty: 2000, buyerCount: 4, workshopCount: 0 });
    expect(made.statusCode).toBe(201);
    const org = made.json().organisation.id as string, as = { token: "tok-sam", org };
    expect((await c.call("GET", "/v1/company/profile", as)).json()).toEqual({ exporterType: "surgical_instruments", usualOrderQty: 200, largestOrderQty: 2000, buyerCount: 4, workshopCount: 0 });
    const customer = (await c.call("POST", "/v1/customers", { ...as, body: { name: "Buyer" } })).json().id as string;
    const order = await c.call("POST", "/v1/orders", { ...as, body: { customerId: customer, buyerPoNo: "PO-1", lines: [{ description: "Scissors", quantity: 100, lotSize: 100 }] } });
    expect(order.json().lines[0].stages.map((s: { name: string }) => s.name)).toEqual(["Forging", "Grinding", "Polishing", "Quality check", "Packing"]);
  });

  it("still accepts a name alone, and refuses an unknown kind", async () => {
    expect((await onboard("bad", { orgName: "Bad Co", exporterType: "rockets" })).statusCode).toBe(400);
    const made = await onboard("ann", { orgName: "Ann Co" });
    expect((await c.call("GET", "/v1/company/profile", { token: "tok-ann", org: made.json().organisation.id })).json().exporterType).toBeNull();
  });
});
