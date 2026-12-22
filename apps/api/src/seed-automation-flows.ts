import { createClient } from "@exora/db";
import { loadRegistries } from "@exora/workflow";
import { seedStarterFlows } from "./starter-flows";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env */ }

/**
 * Puts the built-in workflows into the administrator's own workspace (the same company npm run db:seed:automation makes: AUTOMATION_ORG, else the slug "exora"),
 * as drafts (with --activate: published and switched on, npm run db:seed:flows:active). Run db:seed:automation first. Nothing runs by itself: a workflow waits for its trigger. Safe to run again.
 * It does not run in production.
 */
if (process.env.NODE_ENV === "production") throw new Error("This adds starter workflows to the administrator workspace, so it does not run in production.");
const email = (process.env.AUTOMATION_ADMINS?.trim() || "admin@exora.com").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)[0];
if (!email) throw new Error("AUTOMATION_ADMINS names nobody.");

const prisma = createClient();
try {
  const slug = process.env.AUTOMATION_ORG?.trim() || "exora";
  const org = await prisma.organisation.findUnique({ where: { slug } });
  const user = await prisma.user.findUnique({ where: { email } });
  const member = org && user ? await prisma.membership.findUnique({ where: { orgId_userId: { orgId: org.id, userId: user.id } } }) : null;
  if (!org || !user || member?.status !== "active") throw new Error(`${email} is not an active member of "${slug}". Run: npm run db:seed:automation`);
  const { created, skipped, activated } = await seedStarterFlows(prisma, await loadRegistries(), { orgId: org.id, userId: user.id, activate: process.argv.includes("--activate") });
  for (const n of created) console.log(`${activated.includes(n) ? "switched on" : "draft      "}  ${n}`);
  for (const n of skipped) console.log(`kept         ${n}`);
  console.log(`${org.name} (${org.slug}): ${created.length} added (${activated.length} switched on, ${created.length - activated.length} left as drafts), ${skipped.length} already there. Open /automation/workflows to see them.`);
} finally {
  await prisma.$disconnect();
}
