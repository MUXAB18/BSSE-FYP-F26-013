import { createClient } from "@exora/db";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env */ }

/**
 * Gives each administrator (AUTOMATION_ADMINS, default admin@exora.com) a workspace of their own: Exora's. The automation console is for the administrator
 * alone, so it never lives inside a customer's company. The workspace is the company named by AUTOMATION_ORG (its slug), else the one with the slug "exora",
 * which is created as "Exora" the first time. It sets no password: administrators sign in with Clerk, and their account is linked to this row by the verified
 * email the first time they do. Create the person in Clerk first (docs/AUTH_CLERK.md). Run it again any time: it changes nothing that is already right.
 * It does not run in production.
 */
if (process.env.NODE_ENV === "production") throw new Error("This seeds the administrator workspace, so it does not run in production.");
const admins = (process.env.AUTOMATION_ADMINS?.trim() || "admin@exora.com").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
if (!admins.length) throw new Error("AUTOMATION_ADMINS names nobody, so there is nobody to seed.");

const prisma = createClient();
try {
  const slug = process.env.AUTOMATION_ORG?.trim();
  const org = slug
    ? await prisma.organisation.findUniqueOrThrow({ where: { slug } })
    : await prisma.organisation.upsert({ where: { slug: "exora" }, update: {}, create: { name: "Exora", slug: "exora" } });
  for (const email of admins) {
    const user = await prisma.user.upsert({ where: { email }, update: {}, create: { name: "Administrator", email } });
    await prisma.membership.upsert({ where: { orgId_userId: { orgId: org.id, userId: user.id } }, update: { role: "owner", status: "active" }, create: { orgId: org.id, userId: user.id, role: "owner" } });
    console.log(`${email}: owner of ${org.name} (${org.slug})`);
  }
} finally {
  await prisma.$disconnect();
}
