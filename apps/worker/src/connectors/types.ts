import type { Provider } from "@exora/shared";
import type { EmailOptions } from "./email";
export type { EmailOptions } from "./email";

export type Secret = Record<string, string>;
export interface ConnectionCtx {
  id: string; orgId: string; provider: Provider; externalId: string | null; meta: Record<string, unknown>; secret: Secret;
  /** Saves a refreshed token. Only the worker that just used the old one calls it. */
  persist(secret: Secret, expiresAt?: Date): Promise<void>;
}
/** One email as the providers take it: every recipient, both bodies, files. `key` is the same on every retry of the same message. */
export interface EmailSend {
  to: string[]; cc?: string[]; bcc?: string[]; replyTo?: string;
  subject: string; text: string; html: string;
  /** Shown as the sender's name where the provider allows it (Gmail, SMTP). Outlook always shows the mailbox's own name. */
  fromName?: string;
  attachments?: { filename: string; contentType: string; content: Buffer }[];
  key: string;
}
export interface Exchanged { secret: Secret; meta: Record<string, unknown>; externalId: string; label: string; expiresAt?: Date }

/**
 * A failure retrying cannot fix (bad token, rejected content). The step fails once and the run stops. Anything else thrown is retried.
 * `detail` is what the provider said, kept for sorting the failure (a 403 can mean "reconnect" or "mailbox full"); it never holds a secret.
 */
export class PermanentError extends Error {
  readonly permanent = true;
  constructor(message: string, readonly detail: { status?: number; code?: string } = {}) { super(message); }
}
/** The provider is busy or down. Try again later; when it said how long to wait (Retry-After), that is in `retryAfterMs`. */
export class RetryLaterError extends Error {
  constructor(message: string, readonly retryAfterMs?: number) { super(message); }
}
/** The account's daily allowance is used up. The message is not lost: it waits for tomorrow. (Still a PermanentError for every older caller.) */
export class DailyLimitError extends PermanentError { readonly daily = true; }
/** The provider no longer accepts the saved sign-in (revoked, expired, missing permission). The connection must be reconnected by a person. */
export class AuthError extends PermanentError { readonly auth = true; }

/**
 * Everything the automation engine can do to the outside world. The fake records calls; the live one talks to the providers.
 * `key` is the same on every retry of a step, so a provider that supports idempotency does not act twice.
 */
export interface Connectors {
  /** Proves the credentials work. Returns display data (page name, phone number). Throws if not. */
  check(c: ConnectionCtx): Promise<{ meta?: Record<string, unknown> }>;
  /** `codeVerifier` is the PKCE secret chosen when the sign-in started, if there was one. */
  exchange(provider: Provider, code: string, o?: { codeVerifier?: string }): Promise<Exchanged>;
  /**
   * Sends one email through Gmail, Outlook or SMTP. `id` is what the provider gave back, or null when it gives none (Microsoft Graph).
   * Success means the provider ACCEPTED the message, not that it arrived.
   */
  sendEmail(c: ConnectionCtx, m: EmailSend): Promise<{ id: string | null; /** Set when the provider took the message but turned some recipients away. The message is not sent again. */ warning?: string }>;
  /** Tells the provider to forget a saved sign-in. Best effort: the caller has already erased its own copy. */
  revoke(provider: Provider, secret: Secret): Promise<void>;
  /** `email` applies to Gmail and SMTP only; other providers ignore it. */
  send(c: ConnectionCtx, m: { to: string; text: string; key: string; email?: EmailOptions }): Promise<{ id: string }>;
  post(c: ConnectionCtx, m: { text: string; imageUrl?: string; key: string }): Promise<{ id: string }>;
  appendRow(c: ConnectionCtx, m: { spreadsheetId: string; tab: string; values: string[]; key: string }): Promise<{ id: string }>;
  callWebhook(c: ConnectionCtx, m: { topic: string; payload: Record<string, unknown>; key: string }): Promise<{ id: string }>;
}
