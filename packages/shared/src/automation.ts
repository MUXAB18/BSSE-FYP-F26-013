import { z } from "zod";
import { emailSchema } from "./permissions";
const uuid = z.string().uuid();

/* ---------- Connections: what can be linked, and what each one needs ---------- */

export const PROVIDERS = ["whatsapp_cloud", "facebook_page", "instagram", "telegram_bot", "email_smtp", "gmail", "outlook", "google_sheets", "webhook"] as const;
export const providerSchema = z.enum(PROVIDERS);
export type Provider = z.infer<typeof providerSchema>;
export const CAPABILITIES = ["send_message", "post_page", "append_row", "call_webhook"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export interface ProviderInfo {
  id: Provider; name: string; group: "Messaging" | "Social" | "Data" | "Automation";
  /** `credentials`: the owner pastes keys. `oauth`: the owner signs in on the provider and approves. */
  auth: "credentials" | "oauth";
  can: Capability[];
  /** Fields for a credentials connection. `secret` fields are encrypted and never shown again. */
  fields: { key: string; label: string; secret: boolean; hint: string }[];
  /** What must exist on the provider's side first. Shown to the owner before they connect. */
  prerequisites: string[];
  /** Plain statement of how far this is built, so the screen never promises more than the code does. */
  build: "ready" | "needs-your-app-registration";
  /** What it costs the owner to use. `limits`: free, but the provider caps it. `may-cost`: the provider can charge. */
  cost: "free" | "limits" | "may-cost";
  costNote: string;
  /** Most sends a day we allow through this account, kept under the provider's own cap so it never gets blocked. */
  dailyLimit?: number;
}

export const PROVIDER_CATALOG: Record<Provider, ProviderInfo> = {
  gmail: { id: "gmail", name: "Gmail", group: "Messaging", auth: "oauth", can: ["send_message"], build: "needs-your-app-registration", cost: "limits", costNote: "Free. Gmail allows about 500 emails a day on a personal account, so Exora stops at 400.", dailyLimit: 400,
    fields: [], prerequisites: ["A Google Cloud project (yours) with the Gmail API on and an OAuth client", "The gmail.send permission is a sensitive scope: until Google verifies the app, only test users you list can connect", "Gmail allows about 500 emails a day per personal account, 2000 on Google Workspace"] },
  outlook: { id: "outlook", name: "Outlook / Microsoft 365", group: "Messaging", auth: "oauth", can: ["send_message"], build: "needs-your-app-registration", cost: "limits", costNote: "Free. Microsoft limits sending (about 300 a day on outlook.com, far more on Microsoft 365), so Exora stops at 300.", dailyLimit: 300,
    fields: [], prerequisites: ["A Microsoft Entra app registration (yours) with the delegated permissions Mail.Send and User.Read, and a client secret", "A work or school account may need an administrator to allow the app; a personal outlook.com account does not", "Microsoft does not say whether a message arrived, only that it accepted it"] },
  telegram_bot: { id: "telegram_bot", name: "Telegram bot", group: "Messaging", auth: "credentials", can: ["send_message"], build: "ready", cost: "free", costNote: "Free. Telegram does not charge for bots.",
    fields: [{ key: "botToken", label: "Bot token", secret: true, hint: "From @BotFather after /newbot" }, { key: "chatId", label: "Default chat id", secret: false, hint: "Your group or channel id" }],
    prerequisites: ["Create a bot with @BotFather (free, two minutes)", "Add the bot to the group or channel it should write to"] },
  email_smtp: { id: "email_smtp", name: "Email (SMTP)", group: "Messaging", auth: "credentials", can: ["send_message"], build: "ready", cost: "limits", costNote: "Free with your own mailbox. Most mailboxes cap daily sending, so Exora stops at 200.", dailyLimit: 200,
    fields: [{ key: "host", label: "SMTP host", secret: false, hint: "smtp.gmail.com" }, { key: "port", label: "Port", secret: false, hint: "587" }, { key: "user", label: "Username", secret: false, hint: "you@musab.example" }, { key: "pass", label: "Password or app password", secret: true, hint: "Gmail needs an app password" }, { key: "from", label: "From address", secret: false, hint: "Musab Industries <orders@musab.example>" }],
    prerequisites: ["A mailbox that allows SMTP sign-in (Gmail: turn on 2-step verification, then create an app password)", "For many emails a day use a sending service and set SPF and DKIM on your domain"] },
  webhook: { id: "webhook", name: "Webhook (n8n, Zapier, Make, any URL)", group: "Automation", auth: "credentials", can: ["call_webhook"], build: "ready", cost: "free", costNote: "Free. Self-hosted n8n costs nothing; Zapier and Make have free plans with monthly limits.",
    fields: [{ key: "url", label: "Webhook URL", secret: true, hint: "The Webhook node URL from n8n, Zapier or Make" }, { key: "signingSecret", label: "Signing secret", secret: true, hint: "Optional. We sign every call with it (HMAC SHA-256)" }],
    prerequisites: ["Free option: self-host n8n (community edition) or use any service that gives you a webhook URL", "The URL must be public HTTPS; private and local addresses are refused"] },
  whatsapp_cloud: { id: "whatsapp_cloud", name: "WhatsApp Business (Cloud API)", group: "Messaging", auth: "credentials", can: ["send_message"], build: "ready", cost: "may-cost", costNote: "Meta can charge per conversation, mainly for business-started messages with templates. Check Meta's current price list before turning it on.",
    fields: [{ key: "phoneNumberId", label: "Phone number ID", secret: false, hint: "Meta App > WhatsApp > API setup" }, { key: "accessToken", label: "Permanent access token", secret: true, hint: "System user token, not the 24 hour test token" }, { key: "wabaId", label: "WhatsApp Business Account ID", secret: false, hint: "Needed to list approved templates" }],
    prerequisites: ["A Meta developer app with the WhatsApp product, and a verified Meta Business account", "A phone number that is not already on the WhatsApp app", "Messages to a customer who has not written in the last 24 hours must use a template Meta has approved"] },
  facebook_page: { id: "facebook_page", name: "Facebook Page", group: "Social", auth: "oauth", can: ["post_page", "send_message"], build: "needs-your-app-registration", cost: "free", costNote: "Free. Posting to your own Page costs nothing.",
    fields: [], prerequisites: ["A Meta developer app (yours, registered to Musab Industries)", "App review for pages_manage_posts and pages_messaging before anyone outside your own team can connect", "You must be an admin of the Page"] },
  instagram: { id: "instagram", name: "Instagram professional account", group: "Social", auth: "oauth", can: ["post_page", "send_message"], build: "needs-your-app-registration", cost: "limits", costNote: "Free. Instagram allows about 100 API posts a day, so Exora stops at 50.", dailyLimit: 50,
    fields: [], prerequisites: ["A professional (business or creator) Instagram account linked to a Facebook Page", "The same Meta app as Facebook, with instagram_content_publish and instagram_manage_messages approved"] },
  google_sheets: { id: "google_sheets", name: "Google Sheets", group: "Data", auth: "oauth", can: ["append_row"], build: "needs-your-app-registration", cost: "free", costNote: "Free. Google Sheets has generous free limits.",
    fields: [], prerequisites: ["A Google Cloud project with the Sheets API on and an OAuth client (yours)", "Until Google verifies the app, only test users you list can connect"] },
};

export const connectionStatusSchema = z.enum(["connected", "needs_attention", "disconnected"]);
/** Starting a workflow by hand. `requestId` makes a repeated press harmless. */
export const manualRunBody = z.object({
  payload: z.record(z.string(), z.unknown()).optional(),
  requestId: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/).optional(),
  triggerNodeId: z.string().max(40).optional(),
}).strict();
export const rotateSecretBody = z.object({ graceHours: z.number().int().min(0).max(168).default(24) }).strict();
export const testEmailBody = z.object({ to: z.string().trim().toLowerCase().email().max(200) }).strict();
export const connectBody = z.object({
  provider: providerSchema,
  label: z.string().trim().min(1).max(80),
  credentials: z.record(z.string(), z.string().max(4000)).default({}),
}).strict();
export const connectionDto = z.object({
  id: uuid, provider: providerSchema, label: z.string(), status: connectionStatusSchema,
  /** Non-secret display data, e.g. the page name. Never the credentials. */
  meta: z.record(z.string(), z.unknown()), lastCheckedAt: z.string().nullable(), lastError: z.string().nullable(), createdAt: z.string(),
});
export type ConnectionDto = z.infer<typeof connectionDto>;

/* ---------- Events and the fields a rule may read ---------- */

export interface EventInfo { topic: string; label: string; /** Emitted by the backend today. Others are accepted by the engine and wait for their module. */ live: boolean; fields: string[] }
const base = ["org.name", "event.at"];
export const EVENT_CATALOG: EventInfo[] = [
  { topic: "report.approved", label: "A report was approved", live: true, fields: [...base, "report.id", "report.kind", "report.trigger", "customer.name", "customer.email", "customer.phone", "trackingUrl"] },
  { topic: "delivery.failed", label: "A message could not be delivered", live: true, fields: [...base, "delivery.channel", "delivery.recipient", "delivery.error", "customer.name", "trackingUrl"] },
  { topic: "delivery.delivered", label: "A message was delivered", live: true, fields: [...base, "delivery.channel", "delivery.recipient", "customer.name", "trackingUrl"] },
  { topic: "webhook.received", label: "Something called your hook URL", live: true, fields: [...base, "data.*"] },
  { topic: "lead.created", label: "A new lead arrived", live: false, fields: [...base, "lead.name", "lead.source", "lead.product", "lead.contact"] },
  { topic: "order.status_changed", label: "An order changed status", live: false, fields: [...base, "order.po", "order.status", "customer.name"] },
  { topic: "payment.overdue", label: "A payment is overdue", live: false, fields: [...base, "order.po", "order.balance", "order.due", "customer.name", "customer.email", "customer.phone"] },
];
export const eventTopics = EVENT_CATALOG.map((e) => e.topic);

/* ---------- Automations ---------- */

export const conditionSchema = z.object({
  field: z.string().min(1).max(80),
  op: z.enum(["eq", "neq", "contains", "gt", "lt", "exists"]),
  value: z.union([z.string().max(300), z.number()]).optional(),
}).strict();

const text = z.string().min(1).max(2000);
export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("send_message"), connectionId: uuid, /** Empty means the connection's default chat (Telegram). */ to: z.string().max(200), text,
    /** Email only (Gmail, SMTP). Default: the first line of the text. */ subject: z.string().min(1).max(200).optional(),
    /** Email only. Where customer replies go. */ replyTo: z.string().max(200).optional() }).strict(),
  /**
   * Email through the company's email accounts, from a saved template. Unlike send_message it goes through the email queue, so it has
   * history, retries and a plain-language outcome. `to` is "customer" (the address the event carries) or one fixed address.
   */
  z.object({ type: z.literal("send_email"), accountId: uuid, templateId: uuid, to: z.union([z.literal("customer"), emailSchema]) }).strict(),
  z.object({ type: z.literal("post_page"), connectionId: uuid, text, imageUrl: z.string().url().max(500).optional() }).strict(),
  z.object({ type: z.literal("append_row"), connectionId: uuid, spreadsheetId: z.string().min(5).max(120), tab: z.string().min(1).max(100), values: z.array(z.string().max(500)).min(1).max(26) }).strict(),
  z.object({ type: z.literal("call_webhook"), connectionId: uuid, note: z.string().max(200).optional() }).strict(),
]);
export type Action = z.infer<typeof actionSchema>;

export const triggerSchema = z.object({ event: z.string().refine((t) => eventTopics.includes(t), "Unknown event"), conditions: z.array(conditionSchema).max(10).default([]) }).strict();
export const automationBody = z.object({
  name: z.string().trim().min(1).max(100), enabled: z.boolean().default(false),
  trigger: triggerSchema, actions: z.array(actionSchema).min(1).max(10),
}).strict();
export type AutomationBody = z.infer<typeof automationBody>;
export const automationDto = automationBody.extend({ id: uuid, createdAt: z.string(), hookUrl: z.string().nullable() });
export type AutomationDto = z.infer<typeof automationDto>;
export const runDto = z.object({ id: uuid, automationId: uuid, topic: z.string(), status: z.enum(["running", "succeeded", "failed"]), steps: z.array(z.object({ index: z.number(), type: z.string(), status: z.enum(["done", "failed"]), detail: z.string() })), error: z.string().nullable(), startedAt: z.string(), finishedAt: z.string().nullable() });
export type RunDto = z.infer<typeof runDto>;
