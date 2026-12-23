import { randomUUID } from "node:crypto";
import type { PrismaClient } from "./generated/client";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://exora@localhost:5433/exora_test";

/** Empties every table. Tests only: refuses to run against a database that is not named *_test. */
export async function resetDb(prisma: PrismaClient) {
  const [{ current_database: name }] = await prisma.$queryRaw<{ current_database: string }[]>`select current_database()`;
  if (!name.endsWith("_test")) throw new Error(`resetDb refused: ${name} is not a test database`);
  await prisma.$executeRawUnsafe(`TRUNCATE analytics_daily, analytics_state, delivery_predictions, workshop_load_snapshots, email_attachments, email_messages, email_templates, agent_run_steps, agent_runs, agent_configs, ai_provider_status, rule_firings, business_rule_versions, business_rules, approval_events, approval_requests, invoice_sends, invoice_receipts, invoices, workflow_templates, rate_limit_windows, webhook_deliveries, automation_workers, approval_decisions, automation_approvals, dead_letter_jobs, job_attempts, automation_jobs, schedule_executions, automation_schedules, execution_artifacts, execution_logs, event_deliveries, node_executions, workflow_executions, automation_events, event_subscriptions, automation_triggers, workflow_connections, workflow_nodes, workflow_versions, workflows, progress_events, lot_stages, lots, order_stages, order_lines, orders, vendors, sections, connection_usage, automation_runs, automations, connections, outbox, report_deliveries, reports, channel_preferences, customers, refresh_tokens, sessions, invites, audit_log, memberships, users, organisations RESTART IDENTITY CASCADE`);
}

export async function seedOrg(prisma: PrismaClient, name = "Musab Industries") {
  const org = await prisma.organisation.create({ data: { name, slug: `${name.toLowerCase().replace(/\W+/g, "-")}-${randomUUID().slice(0, 6)}` } });
  const customer = await prisma.customer.create({ data: { orgId: org.id, name: "Nordball Sport GmbH", email: "orders@nordball.example", phoneE164: "+4940555010" } });
  return { org, customer };
}

export function seedReport(prisma: PrismaClient, orgId: string, customerId: string, over: { template?: string; facts?: Record<string, string> } = {}) {
  return prisma.report.create({ data: {
    orgId, customerId, kind: "stage", trigger: "Lot 1 finished hand stitching",
    template: over.template ?? "Hello,\n\n{{stage}} is finished for lot {{lotNo}}. {{qtyDone}} pieces passed.\n\nMusab Industries",
    facts: over.facts ?? { stage: "Hand stitching", lotNo: "1", qtyDone: "500" },
  } });
}
