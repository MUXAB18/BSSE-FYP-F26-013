import { createClient } from "../src";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env */ }
const prisma = createClient();

/** Demo data for local work. Fictional companies on the reserved .example domain. */
const org = await prisma.organisation.upsert({ where: { slug: "musab-industries" }, update: {}, create: { name: "Musab Industries", slug: "musab-industries" } });
const existing = await prisma.customer.findFirst({ where: { orgId: org.id, name: "Nordball Sport GmbH" } });
const customer = existing ?? await prisma.customer.create({ data: { orgId: org.id, name: "Nordball Sport GmbH", email: "orders@nordball.example", phoneE164: "+49405550101", reportMode: "approve_first" } });
for (const channel of ["email", "whatsapp"] as const)
  await prisma.channelPreference.upsert({ where: { customerId_channel: { customerId: customer.id, channel } }, update: {}, create: { orgId: org.id, customerId: customer.id, channel } });
const report = await prisma.report.create({ data: {
  orgId: org.id, customerId: customer.id, kind: "stage", trigger: "Lot 1 finished hand stitching",
  template: "Hello,\n\n{{stage}} is finished for lot {{lotNo}} of your order {{po}}. {{qtyDone}} balls passed.\n\nMusab Industries",
  facts: { stage: "Hand stitching", lotNo: "1", po: "NB-77410", qtyDone: "500" },
} });
console.log(JSON.stringify({ orgId: org.id, customerId: customer.id, reportId: report.id }));
await prisma.$disconnect();
