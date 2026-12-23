import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/** What every log line and audit row of one request shares. Set in an onRequest hook (hardening.ts). */
export interface RequestContext { correlationId: string }
export const requestContext = new AsyncLocalStorage<RequestContext>();
export const currentCorrelationId = (): string | null => requestContext.getStore()?.correlationId ?? null;
/** A caller may send its own id so one action can be followed across systems; anything that is not a plain token is replaced, so it cannot carry markup or log injection. */
export const correlationIdFrom = (header: unknown): string => (typeof header === "string" && /^[A-Za-z0-9._-]{8,64}$/.test(header) ? header : randomUUID());
