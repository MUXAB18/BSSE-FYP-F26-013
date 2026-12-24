export * from "./permissions";
export * from "./invoices";
export * from "./automation";
import { z } from "zod";

export const channelSchema = z.enum(["email", "whatsapp", "sms", "portal"]);
export type Channel = z.infer<typeof channelSchema>;

export const deliveryStatusSchema = z.enum(["queued", "sent", "delivered", "failed"]);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;

/** The only moves a delivery may make. A failed one can be queued again (retry). */
export const DELIVERY_TRANSITIONS: Record<DeliveryStatus, DeliveryStatus[]> = {
  queued: ["sent", "failed"],
  sent: ["delivered", "failed"],
  delivered: [],
  failed: ["queued"],
};
export const canMoveDelivery = (from: DeliveryStatus, to: DeliveryStatus) => DELIVERY_TRANSITIONS[from].includes(to);

export const uuid = z.string().uuid();

/** POST /v1/reports/{id}/approve. `template` is an optional edit; it is validated again on the server. */
export const approveReportBody = z.object({ template: z.string().min(1).max(5000).optional() }).strict();
export const rejectReportBody = z.object({ reason: z.string().min(1).max(500) }).strict();
export const setChannelsBody = z.object({ channels: z.array(channelSchema).max(4) }).strict();

export const deliveryDto = z.object({
  id: uuid, reportId: uuid, customerId: uuid, channel: channelSchema, recipient: z.string(),
  status: deliveryStatusSchema, attempts: z.number().int(), error: z.string().nullable(),
  fallbackFor: channelSchema.nullable(), sentAt: z.string().nullable(), createdAt: z.string(),
});
export type DeliveryDto = z.infer<typeof deliveryDto>;

export const reportStatusSchema = z.enum(["pending_approval", "approved", "rejected"]);
export const reportDto = z.object({
  id: uuid, customerId: uuid, kind: z.enum(["stage", "delay", "payment_reminder"]), trigger: z.string(),
  template: z.string(), facts: z.record(z.string(), z.string()), status: reportStatusSchema, createdAt: z.string(),
});
export type ReportDto = z.infer<typeof reportDto>;

/** RFC 7807 problem details, the API's one error shape. */
export const problem = z.object({ type: z.string(), title: z.string(), status: z.number().int(), detail: z.string().optional(), errors: z.array(z.string()).optional() });
export type Problem = z.infer<typeof problem>;

/** Events carried by the outbox. Each is idempotent on its aggregate id. */
export const TOPICS = {
  reportApproved: "report.approved", deliveryQueued: "delivery.queued", deliveryFailed: "delivery.failed", deliveryDelivered: "delivery.delivered",
  webhookReceived: "webhook.received", connectionCheck: "connection.check", connectionExchange: "connection.exchange", connectionTestEmail: "connection.test_email", connectionRevoke: "connection.revoke",
} as const;
export const deliveryQueuedPayload = z.object({ deliveryId: uuid, orgId: uuid, channel: channelSchema });
export * from "./flow";
export * from "./flow-api";
export * from "./approvals";
export * from "./rules";
export * from "./agents";
export * from "./admin";
export * from "./email";
export * from "./email-issues";
export * from "./delivery-promise";
export * from "./analytics";
export * from "./mobile";
export * from "./orders";
export * from "./company";
