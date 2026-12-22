import type { PrismaClient } from "@exora/db";

export type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
export type Log = (level: "info" | "warn" | "error", message: string, data?: Record<string, unknown>) => void;
export const noLog: Log = () => undefined;

/** One transaction inside one company: row-level security sees only that company's rows (AGENTS.md rule 1, ADR-021). */
export function inOrg<T>(prisma: PrismaClient, orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!orgId) throw new Error("inOrg needs an orgId");
  return prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 30_000, maxWait: 15_000 });
}

/** A transaction allowed to look across companies for ONE purpose (claiming events). Used only by the dispatcher's claim query. */
export function asSystem<T>(prisma: PrismaClient, purpose: "event-dispatch" | "webhook-lookup", fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.system', ${purpose}, true)`; return fn(tx); }, { timeout: 30_000, maxWait: 15_000 });
}

export const errText = (e: unknown, max = 500) => (e instanceof Error ? e.message : String(e)).slice(0, max);
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
