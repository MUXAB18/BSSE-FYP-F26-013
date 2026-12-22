import { z } from "zod";
import { connectionStatusSchema, EVENT_CATALOG } from "./automation";
import { emailIssueDto } from "./email-issues";
import { pageQuery } from "./flow-api";
import { emailSchema } from "./permissions";

/**
 * The email feature's contract (docs/EMAIL_INTEGRATION.md): what a mailbox is, what a message may contain, which
 * `{{variables}}` a template may use, and the shapes the API accepts and returns. The API, the worker and the screens all read this one file.
 */
const uuid = z.string().uuid();

/* ---------- mailboxes ---------- */

/** The linked-account providers that can send email. They are rows of `connections`. */
export const EMAIL_PROVIDERS = ["gmail", "outlook", "email_smtp"] as const;
export const emailProviderSchema = z.enum(EMAIL_PROVIDERS);
export type EmailProvider = z.infer<typeof emailProviderSchema>;
export const isEmailProvider = (p: string): p is EmailProvider => (EMAIL_PROVIDERS as readonly string[]).includes(p);
/** The providers a person signs in to (as opposed to pasting a server and password). */
export const EMAIL_OAUTH_PROVIDERS = ["gmail", "outlook"] as const;
export const emailOauthProviderSchema = z.enum(EMAIL_OAUTH_PROVIDERS);

/** `personal`: only its owner can send through it. `shared`: anyone in the company who may send email. */
export const mailboxScopeSchema = z.enum(["personal", "shared"]);
export type MailboxScope = z.infer<typeof mailboxScopeSchema>;

/** Ports an SMTP account may use. Anything else is refused, so a "mail server" field cannot be used to probe other services. */
export const SMTP_PORTS = [25, 465, 587, 2465, 2525] as const;
export const smtpSecuritySchema = z.enum(["ssl", "starttls"]);
export type SmtpSecurity = z.infer<typeof smtpSecuritySchema>;
/** Implicit TLS on 465 and 2465, a TLS upgrade (required, never optional) on the others. */
export const defaultSmtpSecurity = (port: number): SmtpSecurity => (port === 465 || port === 2465 ? "ssl" : "starttls");

const HOST_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
export const smtpAccountBody = z.object({
  label: z.string().trim().min(1).max(80),
  host: z.string().trim().toLowerCase().regex(HOST_RE, "Not a valid mail server name (for example smtp.example.com)"),
  port: z.number().int().refine((p) => (SMTP_PORTS as readonly number[]).includes(p), `Use one of the usual mail ports: ${SMTP_PORTS.join(", ")}`),
  security: smtpSecuritySchema,
  user: z.string().trim().min(1).max(200),
  pass: z.string().min(1).max(500),
  /** The address messages are sent from. */
  from: emailSchema,
  senderName: z.string().trim().min(1).max(100).optional(),
  scope: mailboxScopeSchema.default("personal"),
}).strict();
export type SmtpAccountBody = z.infer<typeof smtpAccountBody>;

export const oauthStartBody = z.object({ scope: mailboxScopeSchema.default("personal") }).strict();
/** What the console sends after the provider has sent the person back: which sign-in, and the secret only the window that started it knows. */
export const oauthFinishBody = z.object({ pendingId: uuid, nonce: z.string().min(20).max(100) }).strict();
export const oauthStartDto = z.object({ authorizeUrl: z.string().url(), pendingId: uuid, /** Keep it in the window that started the sign-in: finishing needs it. */ nonce: z.string(), fake: z.boolean() });
export type OauthStartDto = z.infer<typeof oauthStartDto>;
/** Which sign-in providers this server is set up for, so a screen says "needs setup" before anyone clicks. */
export const emailSetupDto = z.object({ gmail: z.boolean(), outlook: z.boolean(), fake: z.boolean() });
export type EmailSetupDto = z.infer<typeof emailSetupDto>;
/**
 * One small answer for the banner and the menu badge: can this person send email right now, and which of their accounts need them to
 * sign in again. Plain words only; the same `issue` the account cards show.
 */
export const emailStatusDto = z.object({
  /** At least one account of theirs is connected and working. */
  canSend: z.boolean(),
  /** How many accounts they can see (working or not), so a screen can tell "nothing connected yet" from "something is wrong". */
  accounts: z.number().int(),
  /** The accounts that stopped working, with what to do about each. */
  problems: z.array(z.object({ id: z.string().uuid(), label: z.string(), provider: z.string(), issue: emailIssueDto })),
});
export type EmailStatusDto = z.infer<typeof emailStatusDto>;
export const accountPatchBody = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  senderName: z.string().trim().min(1).max(100).nullable().optional(),
  isDefault: z.boolean().optional(),
}).strict().refine((b) => Object.keys(b).length > 0, "Nothing to change");
export const accountTestBody = z.object({ to: emailSchema.optional() }).strict();

/**
 * `connecting`: signed in, the worker is finishing. `failed`: it could not finish. `issue` says what is wrong in plain words and what to do;
 * `detail` is the raw reason, sent only to someone with email.manage (everyone else gets null).
 */
export const emailAccountDto = z.object({
  id: uuid, provider: emailProviderSchema, label: z.string(), address: z.string().nullable(), senderName: z.string().nullable(),
  status: connectionStatusSchema, phase: z.enum(["ready", "connecting", "failed"]), issue: emailIssueDto.nullable(), detail: z.string().nullable(), lastCheckedAt: z.string().nullable(),
  isDefault: z.boolean(), scope: mailboxScopeSchema, /** It is the caller's own personal mailbox. */ mine: z.boolean(), /** The caller may rename, default or remove it: its owner, or anyone with email.manage. */ canManage: z.boolean(),
  dailyLimit: z.number().int().nullable(), createdAt: z.string(),
});
export type EmailAccountDto = z.infer<typeof emailAccountDto>;

/* ---------- messages ---------- */

/** `draft` is saved but not sent: nothing sends it until a person presses Send. The other five are the states of a message that was asked to go. */
export const EMAIL_STATUSES = ["draft", "queued", "sending", "accepted", "failed", "cancelled"] as const;
export const emailStatusSchema = z.enum(EMAIL_STATUSES);
export type EmailStatus = z.infer<typeof emailStatusSchema>;
/** Nothing more happens to a message in these states (except Retry on a failed one). */
export const EMAIL_FINAL: readonly EmailStatus[] = ["accepted", "failed", "cancelled"];
export const EMAIL_SOURCES = ["compose", "bulk", "automation", "workflow", "test"] as const;
export type EmailSource = (typeof EMAIL_SOURCES)[number];

export const EMAIL_LIMITS = {
  recipientsPerMessage: 50,
  bulkRecipients: 200,
  subject: 200,
  bodyHtml: 200_000,
  bodyText: 100_000,
  attachments: 5,
  attachmentBytes: 3 * 1024 * 1024,
  filename: 100,
  maxAttempts: 5,
  /** A message may be scheduled at most this far ahead. */
  scheduleDays: 30,
} as const;

/** Every attachment type we accept, with the file endings that may carry it. Anything else (programs, scripts, archives) is refused. */
export const ATTACHMENT_TYPES: Record<string, readonly string[]> = {
  "application/pdf": ["pdf"],
  "image/png": ["png"], "image/jpeg": ["jpg", "jpeg"], "image/gif": ["gif"], "image/webp": ["webp"],
  "text/plain": ["txt", "log"], "text/csv": ["csv"],
  "application/msword": ["doc"], "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
  "application/vnd.ms-excel": ["xls"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["xlsx"],
  "application/vnd.ms-powerpoint": ["ppt"], "application/vnd.openxmlformats-officedocument.presentationml.presentation": ["pptx"],
};
/** Why this file may not be attached, or null when it may. Used by the API and again by the worker before sending. */
export function attachmentProblem(a: { filename: string; contentType: string; size: number }): string | null {
  const name = a.filename;
  if (!name || name.length > EMAIL_LIMITS.filename) return `The file name must be 1 to ${EMAIL_LIMITS.filename} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\\/\u0000-\u001f"<>|:*?]/.test(name) || name.startsWith(".") || name.includes("..")) return `"${name.slice(0, 40)}" is not a valid file name`;
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const allowed = ATTACHMENT_TYPES[a.contentType.toLowerCase()];
  if (!allowed) return `"${name.slice(0, 40)}": this kind of file cannot be attached (${a.contentType.slice(0, 60)})`;
  if (!allowed.includes(ext)) return `"${name.slice(0, 40)}" does not look like the kind of file it says it is`;
  if (a.size <= 0) return `"${name.slice(0, 40)}" is empty`;
  return null;
}

/* ---------- template variables ---------- */

/**
 * The only names a template may use. Closed on purpose: a typo is refused when the template is saved instead of reaching a customer as
 * "Hello {{custmer_name}}". `from` says where the value normally comes from; `you` means the sender types it in when sending.
 */
export const TEMPLATE_VARIABLES = [
  { name: "customer_name", label: "Customer name", from: "customer", sample: "Nordball GmbH" },
  { name: "customer_email", label: "Customer email", from: "customer", sample: "buyer@nordball.example" },
  { name: "company_name", label: "Your company name", from: "system", sample: "Musab Industries" },
  { name: "sender_name", label: "Sender name", from: "system", sample: "Ayesha Khan" },
  { name: "today", label: "Today's date", from: "system", sample: "22 December 2026" },
  { name: "order_code", label: "Order code", from: "you", sample: "EX-2027-0042" },
  { name: "order_status", label: "Order status", from: "you", sample: "In production" },
  { name: "order_date", label: "Order date", from: "you", sample: "3 December 2026" },
  { name: "invoice_number", label: "Invoice number", from: "you", sample: "INV-0042" },
  { name: "invoice_amount", label: "Invoice amount", from: "you", sample: "EUR 12,400.00" },
  { name: "invoice_due_date", label: "Invoice due date", from: "you", sample: "15 January 2027" },
  { name: "tracking_url", label: "Tracking link", from: "you", sample: "https://exora.example/track/abc123" },
] as const;
export type TemplateVariableName = (typeof TEMPLATE_VARIABLES)[number]["name"];
export const TEMPLATE_VARIABLE_NAMES: ReadonlySet<string> = new Set(TEMPLATE_VARIABLES.map((v) => v.name));
export const variableNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);
/** Values a person or an automation supplies for variables. */
export const variablesSchema = z.record(variableNameSchema, z.string().max(500)).default({});

/* ---------- templates ---------- */

export const templateBody = z.object({
  name: z.string().trim().min(1).max(100),
  subject: z.string().trim().min(1).max(EMAIL_LIMITS.subject),
  bodyHtml: z.string().min(1).max(EMAIL_LIMITS.bodyHtml),
  /** Optional: made from the HTML when left out. */
  bodyText: z.string().max(EMAIL_LIMITS.bodyText).optional(),
}).strict();
export type TemplateBody = z.infer<typeof templateBody>;
export const templatePreviewBody = z.object({
  templateId: uuid.optional(),
  subject: z.string().max(EMAIL_LIMITS.subject).optional(),
  bodyHtml: z.string().max(EMAIL_LIMITS.bodyHtml).optional(),
  bodyText: z.string().max(EMAIL_LIMITS.bodyText).optional(),
  variables: variablesSchema,
}).strict().refine((b) => !!b.templateId || (b.subject !== undefined && b.bodyHtml !== undefined), "Give a templateId, or a subject and bodyHtml");
export const templateDto = z.object({
  id: uuid, name: z.string(), subject: z.string(), bodyHtml: z.string(), bodyText: z.string(), variables: z.array(z.string()),
  createdAt: z.string(), updatedAt: z.string(),
});
export type TemplateDto = z.infer<typeof templateDto>;
export const templatePreviewDto = z.object({
  subject: z.string(), html: z.string(), text: z.string(),
  /** Variables the template uses that had no value, so the preview shows a sample in their place (nothing would be sent like this). */
  samples: z.array(z.string()),
  /** Names in the template that are not on the list. A template with any of these cannot be saved. */
  unknown: z.array(z.string()),
});
export type TemplatePreviewDto = z.infer<typeof templatePreviewDto>;

/* ---------- sending ---------- */

const address = emailSchema;
const attachmentIn = z.object({
  filename: z.string().min(1).max(EMAIL_LIMITS.filename),
  contentType: z.string().min(3).max(100),
  /** The file, base64. */
  contentBase64: z.string().min(1).max(Math.ceil(EMAIL_LIMITS.attachmentBytes * 1.4)),
}).strict();
const idempotencyKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,100}$/, "Use 8 to 100 letters, digits or _ . : -");
const sendAt = z.string().datetime({ offset: true }).optional();

export const sendEmailBody = z.object({
  /** Default: your default account, else the shared default. */
  accountId: uuid.optional(),
  to: z.array(address).min(1).max(EMAIL_LIMITS.recipientsPerMessage),
  cc: z.array(address).max(EMAIL_LIMITS.recipientsPerMessage).default([]),
  bcc: z.array(address).max(EMAIL_LIMITS.recipientsPerMessage).default([]),
  replyTo: address.optional(),
  /** Needed unless a template supplies one. */
  subject: z.string().trim().min(1).max(EMAIL_LIMITS.subject).optional(),
  bodyHtml: z.string().min(1).max(EMAIL_LIMITS.bodyHtml).optional(),
  bodyText: z.string().min(1).max(EMAIL_LIMITS.bodyText).optional(),
  templateId: uuid.optional(),
  variables: variablesSchema,
  customerId: uuid.optional(),
  /** Send later. Must be in the future and within the next 30 days. */
  sendAt,
  attachments: z.array(attachmentIn).max(EMAIL_LIMITS.attachments).default([]),
  /** Sending the same key twice queues one message. The screen makes one per press of Send. */
  idempotencyKey: idempotencyKey.optional(),
  /** Sending a saved draft: the draft becomes this message. Files already on the draft are kept unless left out of `keepAttachmentIds`. */
  draftId: uuid.optional(),
  keepAttachmentIds: z.array(uuid).max(EMAIL_LIMITS.attachments).default([]),
}).strict().refine((b) => !!b.templateId || (!!b.subject && (!!b.bodyHtml || !!b.bodyText)), { message: "Give a subject and a message, or choose a template" })
  .refine((b) => b.to.length + b.cc.length + b.bcc.length <= EMAIL_LIMITS.recipientsPerMessage, { message: `At most ${EMAIL_LIMITS.recipientsPerMessage} recipients in all` });
export type SendEmailBody = z.infer<typeof sendEmailBody>;

/** Saving a draft takes whatever has been typed so far: nothing is required, and `{{variables}}` stay as typed. */
export const draftBody = z.object({
  accountId: uuid.optional(),
  to: z.array(address).max(EMAIL_LIMITS.recipientsPerMessage).default([]),
  cc: z.array(address).max(EMAIL_LIMITS.recipientsPerMessage).default([]),
  bcc: z.array(address).max(EMAIL_LIMITS.recipientsPerMessage).default([]),
  replyTo: address.optional(),
  subject: z.string().max(EMAIL_LIMITS.subject).default(""),
  bodyHtml: z.string().max(EMAIL_LIMITS.bodyHtml).default(""),
  bodyText: z.string().max(EMAIL_LIMITS.bodyText).default(""),
  templateId: uuid.optional(),
  variables: variablesSchema,
  customerId: uuid.optional(),
  attachments: z.array(attachmentIn).max(EMAIL_LIMITS.attachments).default([]),
  keepAttachmentIds: z.array(uuid).max(EMAIL_LIMITS.attachments).default([]),
}).strict().refine((b) => b.to.length + b.cc.length + b.bcc.length <= EMAIL_LIMITS.recipientsPerMessage, { message: `At most ${EMAIL_LIMITS.recipientsPerMessage} recipients in all` });
export type DraftBody = z.infer<typeof draftBody>;

/** One message per recipient, each from the same template, so nobody sees anyone else's address. No attachments (use a link). */
export const bulkEmailBody = z.object({
  accountId: uuid.optional(),
  templateId: uuid,
  recipients: z.array(z.object({ to: address, customerId: uuid.optional(), variables: variablesSchema }).strict()).min(1).max(EMAIL_LIMITS.bulkRecipients),
  /** Values every recipient shares. A recipient's own value wins. */
  variables: variablesSchema,
  replyTo: address.optional(),
  sendAt,
  /** Run the same key again and nothing is queued twice. Default: a new key each time. */
  idempotencyKey: idempotencyKey.optional(),
}).strict();
export type BulkEmailBody = z.infer<typeof bulkEmailBody>;

export const emailListQuery = pageQuery.extend({
  status: emailStatusSchema.optional(),
  customerId: uuid.optional(),
  accountId: uuid.optional(),
  source: z.enum(EMAIL_SOURCES).optional(),
  batchId: uuid.optional(),
  /** Part of a subject or an address. */
  q: z.string().trim().max(100).optional(),
}).strict();
export type EmailListQuery = z.infer<typeof emailListQuery>;

export const emailMessageDto = z.object({
  id: uuid, status: emailStatusSchema, provider: emailProviderSchema, connectionId: uuid.nullable(), fromAddress: z.string(), fromName: z.string().nullable(),
  to: z.array(z.string()), cc: z.array(z.string()), bcc: z.array(z.string()), replyTo: z.string().nullable(), subject: z.string(),
  attempts: z.number().int(), maxAttempts: z.number().int(), nextAttemptAt: z.string(), scheduledAt: z.string().nullable(), acceptedAt: z.string().nullable(),
  /** Gmail and SMTP give one. Microsoft does not, and this is then null. */
  providerMessageId: z.string().nullable(),
  /** What went wrong, in plain words, and what to do about it. Null when nothing did. */
  issue: emailIssueDto.nullable(),
  /** The raw reason and code. Only someone with email.manage is sent these; for everyone else they are null. */
  detail: z.string().nullable(), errorCode: z.string().nullable(),
  customerId: uuid.nullable(), templateId: uuid.nullable(), automationId: uuid.nullable(), source: z.enum(EMAIL_SOURCES), sourceRef: z.string().nullable(), batchId: uuid.nullable(),
  createdBy: uuid.nullable(), createdAt: z.string(), attachments: z.array(z.object({ id: uuid, filename: z.string(), size: z.number().int() })),
});
export type EmailMessageDto = z.infer<typeof emailMessageDto>;
export const emailMessageDetailDto = emailMessageDto.extend({ bodyHtml: z.string(), bodyText: z.string(), /** What was typed for each {{variable}}. Only drafts keep these. */ variables: z.record(z.string(), z.string()) });
export type EmailMessageDetailDto = z.infer<typeof emailMessageDetailDto>;

/** Small lookup the Compose screen uses to pick a customer. Name and email only. */
export const customerLookupDto = z.object({ id: uuid, name: z.string(), email: z.string().nullable() });
export type CustomerLookupDto = z.infer<typeof customerLookupDto>;

/** Why a message failed, as a short code. People see `issue`, not this. */
export const EMAIL_ERROR_CODES = ["auth", "permanent", "limit", "retries_exhausted", "unknown_outcome", "no_account", "invalid_message", "cancelled"] as const;

/* ---------- email rules: "when this happens, send that email" ---------- */

/** Which template details an event can fill in by itself, from what the event carries. A template that needs more cannot be used with that event. */
export function eventVariables(fields: readonly string[]): string[] {
  const out = new Set<string>(["company_name", "sender_name", "today"]);
  if (fields.includes("customer.name")) out.add("customer_name");
  if (fields.includes("customer.email")) out.add("customer_email");
  if (fields.includes("trackingUrl")) out.add("tracking_url");
  return [...out];
}
export interface RuleEvent { topic: string; label: string; /** Something in the product raises it today. The others are listed so people can see what is coming, and cannot be chosen. */ available: boolean; /** The event carries the customer's email address, so the email can go to the customer. */ toCustomer: boolean; variables: string[] }
export const RULE_EVENTS: RuleEvent[] = EVENT_CATALOG.map((e) => ({ topic: e.topic, label: e.label, available: e.live && e.topic !== "webhook.received", toCustomer: e.fields.includes("customer.email"), variables: eventVariables(e.fields) }));

export const ruleBody = z.object({
  name: z.string().trim().min(1).max(100),
  event: z.string().refine((t) => RULE_EVENTS.some((e) => e.topic === t && e.available), "That event is not available yet"),
  templateId: uuid,
  accountId: uuid,
  /** "customer": the address the event carries. Otherwise one fixed address, for example your own. */
  to: z.union([z.literal("customer"), emailSchema]).default("customer"),
  enabled: z.boolean().default(true),
}).strict();
export type RuleBody = z.infer<typeof ruleBody>;
export const rulePatchBody = z.object({ enabled: z.boolean() }).strict();
export const ruleDto = z.object({
  id: uuid, name: z.string(), enabled: z.boolean(), event: z.string(), eventLabel: z.string(), templateId: uuid, templateName: z.string().nullable(),
  accountId: uuid, accountLabel: z.string().nullable(), to: z.string(),
  /** Why this rule cannot work right now (its template or account is gone, or needs reconnecting), in plain words. */
  issue: emailIssueDto.nullable(),
  lastRun: z.object({ status: z.enum(["running", "succeeded", "failed"]), at: z.string(), /** Plain words, never a provider's. */ note: z.string().nullable() }).nullable(),
  createdAt: z.string(),
});
export type RuleDto = z.infer<typeof ruleDto>;
