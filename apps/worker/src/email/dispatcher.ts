import { decryptSecret, encryptSecret, tenantClient, type Prisma, type PrismaClient } from "@exora/db";
import { randomUUID } from "node:crypto";
import { flagNeedsAttention } from "../connection-jobs";
import { AuthError, DailyLimitError, PermanentError, RetryLaterError, type Connectors, type Secret } from "../connectors/types";

type Tx = Prisma.TransactionClient;
type Level = "info" | "warn" | "error";

export interface DispatcherOptions {
  /** Names this worker on the rows it holds. */
  workerId?: string;
  /** How many messages one round takes. */
  batch?: number;
  /** How long a claimed message may stay "sending" before the worker is presumed dead. Longer than the slowest send. */
  leaseMs?: number;
  /** A run keeps taking rounds until nothing is due or this much time has passed. */
  maxRunMs?: number;
  now?: () => Date;
  /** Counts and ids only. Never an address, a subject or a body. */
  log?: (level: Level, message: string, fields?: Record<string, unknown>) => void;
}
export interface DispatchResult { claimed: number; accepted: number; retried: number; failed: number; deferred: number; unknown: number }

interface Claimed {
  id: string; orgId: string; connectionId: string | null; provider: string; fromName: string | null; to: string[]; cc: string[]; bcc: string[]; replyTo: string | null;
  subject: string; html: string; text: string; attempts: number; maxAttempts: number;
}
type Outcome = { kind: "accepted"; id: string | null; warning?: string } | { kind: "retry"; error: string; after: number; code: string } | { kind: "failed"; error: string; code: string } | { kind: "deferred"; until: Date; error: string };

/** One minute, then double each time, never more than half an hour: with five attempts, the last try is about fifteen minutes after the first. */
export const backoffMs = (attempt: number) => Math.min(60_000 * 2 ** Math.max(0, attempt - 1), 30 * 60_000);
const clean = (s: unknown) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 300);
const nextUtcMidnight = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends the queued email (docs/EMAIL_INTEGRATION.md §6). The `email_messages` table is the queue: a row is due when it is `queued` and its
 * `next_attempt_at` has come (a scheduled time, or the end of a back-off).
 *
 *  - Several workers may run: a message is claimed with FOR UPDATE SKIP LOCKED and a lease, so exactly one worker has it.
 *  - Success means the provider ACCEPTED the message. It is never reported as delivered.
 *  - A worker that dies after claiming leaves a `sending` row behind. We do not know whether the provider got the message, and sending
 *    again could mail a customer twice, so it is marked failed ("unknown outcome") for a person to look at and retry if they choose.
 *  - A provider asking us to slow down, or a network error, is retried with exponential back-off, up to the message's attempt limit.
 *    Anything the provider says is final (a bad address, a rejected message) is not retried. A daily limit waits for tomorrow and
 *    does not use up an attempt.
 *  - Messages of one mailbox go out one at a time, in order; different mailboxes go at the same time.
 */
export class EmailDispatcher {
  private readonly workerId: string; private readonly batch: number; private readonly leaseMs: number; private readonly maxRunMs: number;
  private readonly now: () => Date; private readonly log: NonNullable<DispatcherOptions["log"]>;
  private stopping = false;
  constructor(private readonly prisma: PrismaClient, private readonly connectors: Connectors, private readonly key: Buffer, o: DispatcherOptions = {}) {
    this.workerId = o.workerId ?? `email-${randomUUID().slice(0, 8)}`; this.batch = o.batch ?? 10; this.leaseMs = o.leaseMs ?? 5 * 60_000; this.maxRunMs = o.maxRunMs ?? 30_000;
    this.now = o.now ?? (() => new Date()); this.log = o.log ?? (() => undefined);
  }
  /** No new messages are taken; the ones already taken are finished. */
  stop() { this.stopping = true; }

  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 20_000, maxWait: 10_000 });
  }
  private system<T>(fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.system', 'email-dispatch', true)`; return fn(tx); }, { timeout: 20_000, maxWait: 10_000 });
  }

  /** Rounds until nothing is due (or the time budget is spent or the worker is told to stop). */
  async run(): Promise<DispatchResult> {
    const total: DispatchResult = { claimed: 0, accepted: 0, retried: 0, failed: 0, deferred: 0, unknown: 0 };
    const started = Date.now();
    while (!this.stopping && Date.now() - started < this.maxRunMs) {
      const r = await this.round();
      for (const k of Object.keys(total) as (keyof DispatchResult)[]) total[k] += r[k];
      if (!r.claimed && !r.unknown) break;
    }
    return total;
  }

  /** One round: find what is due, claim it, send it. */
  async round(): Promise<DispatchResult> {
    const res: DispatchResult = { claimed: 0, accepted: 0, retried: 0, failed: 0, deferred: 0, unknown: 0 };
    const at = this.now();
    // Which companies have something due. This is the one look across companies, and the database lets it see only waiting messages.
    const due = await this.system((tx) => tx.$queryRaw<{ id: string; org_id: string }[]>`
      SELECT id, org_id FROM email_messages
      WHERE (status = 'queued' AND next_attempt_at <= ${at}::timestamptz) OR (status = 'sending' AND locked_until < ${at}::timestamptz)
      ORDER BY next_attempt_at, id LIMIT ${this.batch * 4}`);
    if (!due.length) return res;
    const byOrg = new Map<string, string[]>();
    for (const d of due) byOrg.set(d.org_id, [...(byOrg.get(d.org_id) ?? []), d.id]);

    const claimed: Claimed[] = [];
    for (const [orgId, ids] of byOrg) {
      if (claimed.length >= this.batch) break;
      const got = await this.claim(orgId, ids.slice(0, this.batch - claimed.length), at, res);
      claimed.push(...got);
    }
    res.claimed = claimed.length;
    // One mailbox at a time, in order; different mailboxes together.
    const groups = new Map<string, Claimed[]>();
    for (const m of claimed) groups.set(`${m.orgId}:${m.connectionId ?? "none"}`, [...(groups.get(`${m.orgId}:${m.connectionId ?? "none"}`) ?? []), m]);
    await Promise.all([...groups.values()].map(async (list) => {
      for (const m of list) {
        const out = await this.send(m);
        const settled = await this.settle(m, out);
        if (!settled) { this.log("warn", "email lost its lease", { id: m.id }); continue; }
        if (out.kind === "accepted") res.accepted++; else if (out.kind === "retry") res.retried++; else if (out.kind === "deferred") res.deferred++; else res.failed++;
      }
    }));
    this.log("info", "email dispatch round", { ...res });
    return res;
  }

  /**
   * Takes the due messages of one company, inside that company's own transaction. A message found still "sending" after its lease ran out
   * belongs to a worker that stopped; it is failed, not sent again (see the class comment).
   */
  private claim(orgId: string, ids: string[], at: Date, res: DispatchResult): Promise<Claimed[]> {
    return this.tx(orgId, async (tx) => {
      const hit = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM email_messages
        WHERE org_id = ${orgId}::uuid AND id = ANY(${ids}::uuid[])
          AND ((status = 'queued' AND next_attempt_at <= ${at}::timestamptz) OR (status = 'sending' AND locked_until < ${at}::timestamptz))
        ORDER BY next_attempt_at, id FOR UPDATE SKIP LOCKED`;
      const out: Claimed[] = [];
      for (const { id } of hit) {
        const m = await tx.emailMessage.findFirstOrThrow({ where: { id, orgId } });
        if (m.status === "sending") {
          await tx.emailMessage.update({ where: { id }, data: { status: "failed", errorCode: "unknown_outcome", lockedUntil: null, lockedBy: null,
            error: "The worker stopped while sending this, so we cannot tell whether it went out. Check the mailbox's Sent folder before sending it again." } });
          res.unknown++; this.log("warn", "email left sending by a stopped worker", { id });
          continue;
        }
        await tx.emailMessage.update({ where: { id }, data: { status: "sending", attempts: { increment: 1 }, lockedUntil: new Date(at.getTime() + this.leaseMs), lockedBy: this.workerId } });
        out.push({ id, orgId, connectionId: m.connectionId, provider: m.provider, fromName: m.fromName, to: m.toAddresses, cc: m.ccAddresses, bcc: m.bccAddresses, replyTo: m.replyTo,
          subject: m.subject, html: m.bodyHtml, text: m.bodyText, attempts: m.attempts + 1, maxAttempts: m.maxAttempts });
      }
      return out;
    });
  }

  /** Hands one message to its provider and sorts what comes back. Never throws. */
  private async send(m: Claimed): Promise<Outcome> {
    try {
      if (!m.connectionId) return { kind: "failed", code: "no_account", error: "The email account was removed before this was sent." };
      const db = tenantClient(this.prisma, m.orgId);
      const c = await db.connection.findUnique({ where: { id: m.connectionId } });
      if (!c || c.status === "disconnected" || !c.secretEnc) return { kind: "failed", code: "no_account", error: "The email account was removed before this was sent." };
      if (c.status !== "connected") return { kind: "failed", code: "auth", error: `${c.label} needs to be reconnected${c.lastError ? ` (${clean(c.lastError).slice(0, 120)})` : ""}. Reconnect it, then send this again.` };
      const files = await this.tx(m.orgId, (tx) => tx.emailAttachment.findMany({ where: { messageId: m.id, orgId: m.orgId } }));
      if (files.some((f) => !f.content)) return { kind: "failed", code: "invalid_message", error: "An attachment is no longer stored. Compose the message again." };
      const secret = decryptSecret<Secret>(this.key, c.secretEnc, c.id);
      const ctx = { id: c.id, orgId: m.orgId, provider: c.provider, externalId: c.externalId, meta: c.meta as Record<string, unknown>, secret,
        persist: async (s: Secret, expiresAt?: Date) => { await db.connection.updateMany({ where: { id: c.id }, data: { secretEnc: encryptSecret(this.key, s, c.id), ...(expiresAt ? { expiresAt } : {}) } }); } };
      const r = await this.connectors.sendEmail(ctx, {
        to: m.to, ...(m.cc.length ? { cc: m.cc } : {}), ...(m.bcc.length ? { bcc: m.bcc } : {}), ...(m.replyTo ? { replyTo: m.replyTo } : {}),
        subject: m.subject, text: m.text, html: m.html, ...(m.fromName ? { fromName: m.fromName } : {}),
        ...(files.length ? { attachments: files.map((f) => ({ filename: f.filename, contentType: f.contentType, content: Buffer.from(f.content!) })) } : {}), key: `msg:${m.id}`,
      });
      return { kind: "accepted", id: r.id, ...(r.warning ? { warning: clean(r.warning) } : {}) };
    } catch (e) {
      const msg = clean((e as Error).message) || "The email could not be sent";
      if (e instanceof DailyLimitError) return { kind: "deferred", until: new Date(nextUtcMidnight(this.now()).getTime() + Math.floor(Math.random() * 300_000)), error: "This account reached its daily sending limit. The message will be sent tomorrow." };
      if (e instanceof AuthError) {
        if (m.connectionId) await flagNeedsAttention(this.prisma, m.orgId, m.connectionId, msg).catch(() => undefined);
        return { kind: "failed", code: "auth", error: msg };
      }
      if (e instanceof PermanentError) return { kind: "failed", code: "permanent", error: msg };
      if (m.attempts >= m.maxAttempts) return { kind: "failed", code: "retries_exhausted", error: `Gave up after ${m.attempts} tries. Last problem: ${msg}` };
      const after = Math.max(backoffMs(m.attempts), e instanceof RetryLaterError ? e.retryAfterMs ?? 0 : 0);
      return { kind: "retry", error: msg, after, code: "retrying" };
    }
  }

  /**
   * Writes the outcome, only if this worker still holds the message (if its lease was taken, someone else already decided). The write
   * is tried again if the database blinks, because the provider may already have the message and the record must not say otherwise.
   */
  private async settle(m: Claimed, o: Outcome): Promise<boolean> {
    const at = this.now();
    const released = { lockedUntil: null, lockedBy: null };
    const data: Prisma.EmailMessageUncheckedUpdateManyInput =
      o.kind === "accepted" ? { status: "accepted", acceptedAt: at, providerMessageId: o.id, error: o.warning ?? null, errorCode: o.warning ? "partial" : null, ...released }
      : o.kind === "retry" ? { status: "queued", nextAttemptAt: new Date(at.getTime() + o.after), error: o.error, errorCode: o.code, ...released }
      : o.kind === "deferred" ? { status: "queued", attempts: Math.max(0, m.attempts - 1), nextAttemptAt: o.until, error: o.error, errorCode: "limit", ...released }
      : { status: "failed", error: o.error, errorCode: o.code, ...released };
    for (let i = 0; ; i++) {
      try {
        return await this.tx(m.orgId, async (tx) => {
          const r = await tx.emailMessage.updateMany({ where: { id: m.id, orgId: m.orgId, status: "sending", lockedBy: this.workerId }, data });
          if (!r.count) return false;
          // The bytes of a file are kept only while someone might still need to send them: not once it is accepted.
          if (o.kind === "accepted") await tx.emailAttachment.updateMany({ where: { messageId: m.id, orgId: m.orgId }, data: { content: null } });
          return true;
        });
      } catch (e) {
        if (i >= 3) { this.log("error", "email outcome could not be saved", { id: m.id, kind: o.kind }); throw e; }
        await wait(500 * (i + 1));
      }
    }
  }
}
