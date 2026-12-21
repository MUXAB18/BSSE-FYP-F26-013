import type { Provider } from "@exora/shared";

export type Secret = Record<string, string>;
export interface ConnectionCtx {
  id: string; orgId: string; provider: Provider; externalId: string | null; meta: Record<string, unknown>; secret: Secret;
  /** Saves a refreshed token. Only the worker that just used the old one calls it. */
  persist(secret: Secret, expiresAt?: Date): Promise<void>;
}
export interface Exchanged { secret: Secret; meta: Record<string, unknown>; externalId: string; label: string; expiresAt?: Date }

/** A failure retrying cannot fix (bad token, rejected content). The step fails once and the run stops. Anything else thrown is retried. */
export class PermanentError extends Error { readonly permanent = true; }

/**
 * Everything the automation engine can do to the outside world. The fake records calls; the live one talks to the providers.
 * `key` is the same on every retry of a step, so a provider that supports idempotency does not act twice.
 */
export interface Connectors {
  /** Proves the credentials work. Returns display data (page name, phone number). Throws if not. */
  check(c: ConnectionCtx): Promise<{ meta?: Record<string, unknown> }>;
  exchange(provider: Provider, code: string): Promise<Exchanged>;
  send(c: ConnectionCtx, m: { to: string; text: string; key: string }): Promise<{ id: string }>;
  post(c: ConnectionCtx, m: { text: string; imageUrl?: string; key: string }): Promise<{ id: string }>;
  appendRow(c: ConnectionCtx, m: { spreadsheetId: string; tab: string; values: string[]; key: string }): Promise<{ id: string }>;
  callWebhook(c: ConnectionCtx, m: { topic: string; payload: Record<string, unknown>; key: string }): Promise<{ id: string }>;
}
