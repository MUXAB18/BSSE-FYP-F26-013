/**
 * Demo data for trying the mobile app: one exporter company with an owner, a vendor user, a worker and a client user, plus
 * one confirmed order cut in three lots. Local only: run it against the API you started with PROVIDERS=fake and a local database.
 *   API_URL=http://127.0.0.1:4000 DATABASE_URL=postgresql://... npx tsx scripts/seed-mobile-demo.ts
 * Sign-ins (password for all: DEMO_PASSWORD below): owner@demo.exora.test, vendor@demo.exora.test, worker@demo.exora.test, client@demo.exora.test.
 */
import { createClient, tenantClient } from "@exora/db";

export const DEMO_PASSWORD = "Demo-Exora-2027!";
const API = process.env.API_URL ?? "http://127.0.0.1:4000";
const post = async (path: string, body: object, token?: string, org?: string) => {
  const r = await fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(org ? { "x-org-id": org } : {}) }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return r.json() as Promise<any>;
};

const prisma = createClient();
const owner = await post("/v1/auth/signup", { name: "Demo Owner", email: "owner@demo.exora.test", password: DEMO_PASSWORD, orgName: "Demo Sports Sialkot" });
const orgId = owner.organisation.id as string, token = owner.tokens.accessToken as string;
const member = async (role: string, name: string, email: string) => {
  const inv = await post("/v1/team/invites", { email, role }, token, orgId);
  const acc = await post("/v1/auth/invites/accept", { token: inv.token, name, password: DEMO_PASSWORD });
  const me = await fetch(`${API}/v1/auth/me`, { headers: { authorization: `Bearer ${acc.tokens.accessToken}` } }).then((r) => r.json() as Promise<any>);
  return me.user.id as string;
};
const vendorUser = await member("vendor_worker", "Bilal Stitching", "vendor@demo.exora.test");
const worker = await member("worker", "Imran Cutter", "worker@demo.exora.test");
const client = await member("buyer_viewer", "Nordball Buyer", "client@demo.exora.test");

const db = tenantClient(prisma, orgId);
const vendor = await db.vendor.create({ data: { legalName: "Bilal Stitching Works", displayName: "Unit 17", area: "Sialkot", capabilities: ["stitch"], status: "active" } as never });
const section = await db.section.create({ data: { name: "Cutting", stageCodes: ["cut"] } as never });
const customer = await db.customer.create({ data: { name: "Nordball Sport GmbH" } as never });
const order = await db.order.create({ data: { customerId: customer.id, code: "EX-2027-0001", buyerPoNo: "NB-8841", status: "in_production", promisedShipDate: new Date(Date.now() + 30 * 86_400_000) } as never });
const line = await db.orderLine.create({ data: { orderId: order.id, description: "Match ball, 32 panel, size 5", sku: "MB-32-5", quantity: 600 } as never });
const stages = [["cut", "Cutting", "کٹنگ"], ["stitch", "Stitching", "سلائی"], ["pack", "Packing", "پیکنگ"]] as const;
const defs = [];
for (const [i, [code, en, ur]] of stages.entries()) defs.push(await db.orderStage.create({ data: { orderLineId: line.id, seq: i + 1, code, nameEn: en, nameUr: ur } as never }));
for (const n of [1, 2, 3]) {
  const lot = await db.lot.create({ data: { orderLineId: line.id, lotNo: n, quantity: 200, qrToken: `demo-lot-${n}`, status: "planned" } as never });
  for (const [i, d] of defs.entries()) await db.lotStage.create({ data: { lotId: lot.id, orderStageId: d.id, qtyIn: i === 0 ? 200 : 0, ...(i === 1 ? { assigneeType: "vendor", vendorId: vendor.id } : { assigneeType: "section", sectionId: section.id }) } as never });
}
const link = (userId: string, data: object) => prisma.membership.update({ where: { orgId_userId: { orgId, userId } }, data });
await link(vendorUser, { vendorId: vendor.id }); await link(worker, { sectionId: section.id }); await link(client, { customerId: customer.id });
console.log("Demo ready. Company:", orgId, "· QR tokens: demo-lot-1, demo-lot-2, demo-lot-3");
await prisma.$disconnect();
