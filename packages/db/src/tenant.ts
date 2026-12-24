import type { PrismaClient } from "./generated/client";

/** Models that carry an org_id column. Every query on them is scoped to one organisation. */
const TENANT_MODELS = new Set(["DeliveryPrediction", "WorkshopLoadSnapshot", "AnalyticsDaily", "AnalyticsState", "EmailTemplate", "EmailMessage", "EmailAttachment", "AgentConfig", "AgentRun", "AgentRunStep", "ApprovalRequest", "ApprovalEvent", "BusinessRule", "BusinessRuleVersion", "RuleFiring", "Customer", "ChannelPreference", "Report", "ReportDelivery", "Outbox", "Invite", "Membership", "Connection", "Automation", "AutomationRun", "ConnectionUsage", "Section", "Vendor", "Order", "OrderLine", "OrderStage", "Lot", "LotStage", "ProgressEvent", "Workflow", "WorkflowVersion", "WorkflowNode", "WorkflowConnection", "AutomationTrigger", "EventSubscription", "AutomationEvent", "EventDelivery", "WorkflowExecution", "NodeExecution", "ExecutionLog", "ExecutionArtifact", "AutomationJob", "JobAttempt", "DeadLetterJob", "AutomationSchedule", "ScheduleExecution", "AutomationApproval", "ApprovalDecision", "WebhookDelivery", "WorkflowTemplate", "Invoice", "InvoiceReceipt", "InvoiceSend", "Issue", "Notification", "StoredFile"]);
/** Tables that also have row-level security in the database. Their queries run in a transaction that first sets `app.org_id`. */
const RLS_MODELS = new Set(["DeliveryPrediction", "WorkshopLoadSnapshot", "AnalyticsDaily", "AnalyticsState", "EmailTemplate", "EmailMessage", "EmailAttachment", "AgentConfig", "AgentRun", "AgentRunStep", "ApprovalRequest", "ApprovalEvent", "BusinessRule", "BusinessRuleVersion", "RuleFiring", "Section", "Vendor", "Order", "OrderLine", "OrderStage", "Lot", "LotStage", "ProgressEvent", "Workflow", "WorkflowVersion", "WorkflowNode", "WorkflowConnection", "AutomationTrigger", "EventSubscription", "AutomationEvent", "EventDelivery", "WorkflowExecution", "NodeExecution", "ExecutionLog", "ExecutionArtifact", "DeadLetterJob", "AutomationApproval", "ApprovalDecision", "WebhookDelivery", "WorkflowTemplate", "Invoice", "InvoiceReceipt", "InvoiceSend", "Issue", "Notification", "StoredFile"]);
const delegate = (model: string) => model.charAt(0).toLowerCase() + model.slice(1);
const FILTERED = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy", "update", "updateMany", "updateManyAndReturn", "delete", "deleteMany"]);

/**
 * AGENTS.md rule 1: a client whose every query on tenant data is limited to `orgId`, and whose
 * every write stamps `orgId`. An operation it does not know how to scope throws instead of running.
 * Nested writes (for example `deliveries: { create }`) are not stamped: pass `orgId` there yourself.
 */
export function tenantClient(prisma: PrismaClient, orgId: string) {
  if (!orgId) throw new Error("tenantClient needs an orgId");
  return prisma.$extends({
    name: "tenant-scope",
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          const a = { ...(args as Record<string, unknown>) };
          const stamp = (d: unknown) => ({ ...(d as object), orgId });
          if (FILTERED.has(operation)) a.where = { ...(a.where as object), orgId };
          else if (operation === "create") a.data = stamp(a.data);
          else if (operation === "createMany" || operation === "createManyAndReturn") a.data = Array.isArray(a.data) ? a.data.map(stamp) : stamp(a.data);
          else if (operation === "upsert") { a.where = { ...(a.where as object), orgId }; a.create = stamp(a.create); }
          else throw new Error(`tenantClient cannot scope ${model}.${operation}`);
          if (!RLS_MODELS.has(model)) return query(a);
          // Same query, same arguments, but inside a transaction that tells Postgres which organisation this is.
          return prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`;
            return (tx as unknown as Record<string, Record<string, (x: unknown) => Promise<unknown>>>)[delegate(model)][operation](a);
          });
        },
      },
    },
  });
}
export type TenantClient = ReturnType<typeof tenantClient>;
