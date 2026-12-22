import { createClient } from "@exora/db";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env */ }

/**
 * Makes each administrator (AUTOMATION_ADMINS, default admin@exora.com) the owner of the demo company, so the automation console has a company with
 * data to show on first sign-in. It sets no password: administrators sign in with Clerk, and their account is linked to this row by the verified
 * email the first time they do. Create the person in Clerk first (docs/AUTH_CLERK.md). Run it again any time: it changes nothing that is already right.
 * It is for the demo company, so it does not run in production.
 */
if (process.env.NODE_ENV === "production") throw new Error("This seeds the demo company, so it does not run in production.");
const admins = (process.env.AUTOMATION_ADMINS?.trim() || "admin@exora.com").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
if (!admins.length) throw new Error("AUTOMATION_ADMINS names nobody, so there is nobody to seed.");

const prisma = createClient();
try {
  // The same company the main seed (`npm run db:seed`) makes, so its customers and reports are the administrator's too.
  const org = await prisma.organisation.upsert({ where: { slug: "musab-industries" }, update: {}, create: { name: "Musab Industries", slug: "musab-industries" } });
  for (const email of admins) {
    const user = await prisma.user.upsert({ where: { email }, update: {}, create: { name: "Administrator", email } });
    await prisma.membership.upsert({ where: { orgId_userId: { orgId: org.id, userId: user.id } }, update: { role: "owner", status: "active" }, create: { orgId: org.id, userId: user.id, role: "owner" } });
    console.log(`${email}: owner of ${org.name}`);
  }
} finally {
  await prisma.$disconnect();
}
