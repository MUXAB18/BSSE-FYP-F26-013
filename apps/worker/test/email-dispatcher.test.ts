import { createClient, encryptSecret, parseKey, type PrismaClient } from "@exora/db";
import { resetDb, seedOrg, TEST_DATABASE_URL } from "@exora/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeConnectors } from "../src/connectors/fake";
import { AuthError, DailyLimitError, PermanentError, RetryLaterError, type Connectors, type EmailSend } from "../src/connectors/types";
import { backoffMs, EmailDispatcher, type DispatcherOptions } from "../src/email/dispatcher";
import { withQuota } from "../src/quota";

let prisma: PrismaClient;
const KEY = parseKey(Buffer.alloc(32, 7).toString("base64"));
beforeAll(() => { prisma = createClient(TEST_DATABASE_URL); });
afterAll(() => prisma.$disconnect());
beforeEach(() => resetDb(prisma));

const T0 = new Date("2027-03-10T09:00:00Z");
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

async function mailbox(orgId: string, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  await prisma.connection.create({ data: { id, orgId, provider: "gmail", label: "Gmail", externalId: `a-${id}@gmail.example`, status: "connected", secretEnc: encryptSecret(KEY, { email: "orders@musab.example", accessToken: "x" }, id), meta: {}, scopes: [], ...over } as never });
  return id;
}
async function message(orgId: string, connectionId: string | null, over: Record<string, unknown> = {}) {
  return prisma.emailMessage.create({ data: { orgId, connectionId, provider: "gmail", fromAddress: "orders@musab.example", fromName: "Musab Industries", toAddresses: ["buyer@nordball.example"], subject: "Invoice INV-1", bodyHtml: "<p>Please pay.</p>", bodyText: "Please pay.", nextAttemptAt: T0, ...over } as never });
}
const reload = (id: string) => prisma.emailMessage.findUniqueOrThrow({ where: { id } });
const dispatcher = (c: Connectors, o: DispatcherOptions = {}) => new EmailDispatcher(prisma, c, KEY, { now: () => T0, ...o });
/** The real fake connectors, but a hook decides what a send does. */
const stub = (sendEmail: Connectors["sendEmail"]): Connectors => ({ ...fakeConnectors(), sendEmail });

describe("sending what is due", () => {
  it("sends a queued message through its mailbox and records that the provider ACCEPTED it", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    const m = await message(org.id, box, { toAddresses: ["a@x.example", "b@x.example"], ccAddresses: ["c@x.example"], bccAddresses: ["d@x.example"], replyTo: "sales@musab.example" });
    const r = await dispatcher(f).run();
    expect(r).toMatchObject({ claimed: 1, accepted: 1, failed: 0, retried: 0 });
    expect(await reload(m.id)).toMatchObject({ status: "accepted", attempts: 1, acceptedAt: T0, providerMessageId: expect.stringMatching(/^fake-/), error: null, errorCode: null, lockedUntil: null, lockedBy: null });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ kind: "sendEmail", connectionId: box, provider: "gmail", args: { to: ["a@x.example", "b@x.example"], cc: ["c@x.example"], bcc: ["d@x.example"], replyTo: "sales@musab.example", subject: "Invoice INV-1", text: "Please pay.", html: "<p>Please pay.</p>", fromName: "Musab Industries" } });
  });

  it("leaves a message alone until its time comes, then sends it", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    const m = await message(org.id, box, { nextAttemptAt: minutes(30), scheduledAt: minutes(30) });
    expect((await dispatcher(f).run()).claimed).toBe(0);
    expect((await reload(m.id)).status).toBe("queued");
    expect((await dispatcher(f, { now: () => minutes(31) }).run()).accepted).toBe(1);
    expect(await reload(m.id)).toMatchObject({ status: "accepted", acceptedAt: minutes(31), scheduledAt: minutes(30) });
  });

  it("ignores messages that are finished or cancelled", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    await message(org.id, box, { status: "accepted", acceptedAt: T0 }); await message(org.id, box, { status: "failed" }); await message(org.id, box, { status: "cancelled" });
    expect((await dispatcher(f).run()).claimed).toBe(0); expect(f.calls).toHaveLength(0);
  });

  it("keeps a missing provider message id as null instead of inventing one (Microsoft gives none)", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id, { provider: "outlook" });
    const m = await message(org.id, box, { provider: "outlook" });
    await dispatcher(stub(async () => ({ id: null }))).run();
    expect(await reload(m.id)).toMatchObject({ status: "accepted", providerMessageId: null });
  });

  it("calls it accepted but keeps the warning when the server turned some recipients away", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    const m = await message(org.id, box, { toAddresses: ["partial@x.example", "b@x.example"] });
    await dispatcher(fakeConnectors()).run();
    expect(await reload(m.id)).toMatchObject({ status: "accepted", errorCode: "partial", error: "The mail server turned away 1 recipient" });
  });

  it("drops the bytes of its files once accepted, and keeps their names and sizes", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    const m = await message(org.id, box);
    await prisma.emailAttachment.create({ data: { orgId: org.id, messageId: m.id, filename: "invoice.pdf", contentType: "application/pdf", size: 13, content: Buffer.from("%PDF-1.4 test") } });
    await dispatcher(f).run();
    expect(f.calls[0]!.args.attachments).toEqual([{ filename: "invoice.pdf", bytes: 13 }]);
    expect(await prisma.emailAttachment.findFirstOrThrow({ where: { messageId: m.id } })).toMatchObject({ filename: "invoice.pdf", size: 13, content: null });
  });

  it("sends one mailbox's messages one at a time, in order, and each at most once", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    let running = 0, peak = 0; const order: string[] = [];
    const c = stub(async (_c, m: EmailSend) => { running++; peak = Math.max(peak, running); order.push(m.subject); await new Promise((r) => setTimeout(r, 15)); running--; return { id: `id-${m.subject}` }; });
    for (let i = 1; i <= 6; i++) await message(org.id, box, { subject: `m${i}`, nextAttemptAt: new Date(T0.getTime() - (10 - i) * 1000) });
    await dispatcher(c).run();
    expect(order).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]); expect(peak).toBe(1);
  });

  it("sends different mailboxes at the same time", async () => {
    const { org } = await seedOrg(prisma), a = await mailbox(org.id), b = await mailbox(org.id);
    let running = 0, peak = 0;
    const c = stub(async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 40)); running--; return { id: "x" }; });
    await message(org.id, a); await message(org.id, b);
    await dispatcher(c).run();
    expect(peak).toBe(2);
  });

  it("works through more than one round until the queue is empty", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    for (let i = 0; i < 12; i++) await message(org.id, box, { subject: `s${i}` });
    const r = await dispatcher(f, { batch: 5 }).run();
    expect(r.accepted).toBe(12); expect(f.calls).toHaveLength(12);
  });
});

describe("when the provider says no", () => {
  it("a final refusal fails the message at once, says why, and is not tried again", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    const m = await message(org.id, box, { toAddresses: ["reject@x.example"] });
    expect((await dispatcher(f).run()).failed).toBe(1);
    expect(await reload(m.id)).toMatchObject({ status: "failed", attempts: 1, errorCode: "permanent", error: "The provider refused this recipient", lockedUntil: null });
    expect((await dispatcher(f, { now: () => minutes(600) }).run()).claimed).toBe(0);
  });

  it("a slow-down waits at least as long as the provider asked, then succeeds on the next try", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    const m = await message(org.id, box, { toAddresses: ["slow@x.example"] });
    expect((await dispatcher(f).run()).retried).toBe(1);
    const after1 = await reload(m.id);
    expect(after1).toMatchObject({ status: "queued", attempts: 1, errorCode: "retrying", error: "The provider asked us to slow down" });
    expect(after1.nextAttemptAt.getTime()).toBe(T0.getTime() + backoffMs(1));        // 1 minute beats the 30 seconds it asked for
    expect((await dispatcher(f, { now: () => minutes(0.5) }).run()).claimed).toBe(0); // too soon
    expect((await dispatcher(f, { now: () => minutes(2) }).run()).accepted).toBe(1);
    expect(await reload(m.id)).toMatchObject({ status: "accepted", attempts: 2, error: null, errorCode: null });
  });

  it("waits for as long as a provider says when that is longer than the back-off", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    const m = await message(org.id, box);
    await dispatcher(stub(async () => { throw new RetryLaterError("busy", 20 * 60_000); })).run();
    expect((await reload(m.id)).nextAttemptAt.getTime()).toBe(T0.getTime() + 20 * 60_000);
  });

  it("backs off exponentially and gives up at the message's attempt limit, keeping the last problem", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    const m = await message(org.id, box, { maxAttempts: 3 });
    const c = stub(async () => { throw new Error("socket hang up"); });
    let now = T0; const gaps: number[] = [];
    for (let i = 1; i <= 3; i++) {
      await dispatcher(c, { now: () => now }).run();
      const row = await reload(m.id);
      expect(row.attempts).toBe(i);
      if (row.status === "queued") { gaps.push(row.nextAttemptAt.getTime() - now.getTime()); now = row.nextAttemptAt; }
    }
    expect(gaps).toEqual([60_000, 120_000]);
    expect(await reload(m.id)).toMatchObject({ status: "failed", attempts: 3, errorCode: "retries_exhausted", error: "Gave up after 3 tries. Last problem: socket hang up" });
  });

  it("back-off doubles up to half an hour", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((n) => backoffMs(n) / 60_000)).toEqual([1, 2, 4, 8, 16, 30, 30, 30]);
  });

  it("a refused sign-in fails the message, marks the mailbox as needing attention, and fails the rest without calling the provider", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    const first = await message(org.id, box, { nextAttemptAt: new Date(T0.getTime() - 2000) }), second = await message(org.id, box, { nextAttemptAt: new Date(T0.getTime() - 1000) });
    let calls = 0;
    await dispatcher(stub(async () => { calls++; throw new AuthError("Google no longer accepts this sign-in. Reconnect Gmail."); })).run();
    expect(calls).toBe(1);
    expect(await reload(first.id)).toMatchObject({ status: "failed", errorCode: "auth", error: "Google no longer accepts this sign-in. Reconnect Gmail." });
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: box } })).toMatchObject({ status: "needs_attention", lastError: "Google no longer accepts this sign-in. Reconnect Gmail." });
    // the second was claimed after the mailbox was flagged, or in the same round before it: either way it ends up failed with the same code
    await dispatcher(stub(async () => { calls++; return { id: "x" }; })).run();
    expect(await reload(second.id)).toMatchObject({ status: "failed", errorCode: "auth" });
    expect(calls).toBe(1);
  });

  it("a mailbox that was removed fails its messages with a plain reason", async () => {
    const { org } = await seedOrg(prisma), f = fakeConnectors();
    const gone = await message(org.id, null);
    await dispatcher(f).run();
    expect(await reload(gone.id)).toMatchObject({ status: "failed", errorCode: "no_account", error: "The email account was removed before this was sent." });
    const box = await mailbox(org.id, { status: "disconnected", secretEnc: null }), off = await message(org.id, box);
    await dispatcher(f).run();
    expect((await reload(off.id)).errorCode).toBe("no_account");
    expect(f.calls).toHaveLength(0);
  });

  it("will not send through another company's mailbox", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B"), f = fakeConnectors();
    const theirs = await mailbox(b.org.id), m = await message(a.org.id, theirs);
    await dispatcher(f).run();
    expect(await reload(m.id)).toMatchObject({ status: "failed", errorCode: "no_account" });
    expect(f.calls).toHaveLength(0);
  });

  it("a message whose file is no longer stored fails instead of going out without it", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    const m = await message(org.id, box);
    await prisma.emailAttachment.create({ data: { orgId: org.id, messageId: m.id, filename: "a.pdf", contentType: "application/pdf", size: 5 } });
    await dispatcher(f).run();
    expect(await reload(m.id)).toMatchObject({ status: "failed", errorCode: "invalid_message" });
    expect(f.calls).toHaveLength(0);
  });

  it("the provider is asked once for each message however many times it is retried (same key every time)", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), keys: string[] = [];
    const m = await message(org.id, box, { maxAttempts: 3 });
    const c = stub(async (_c, e) => { keys.push(e.key); throw new Error("boom"); });
    let now = T0;
    for (let i = 0; i < 3; i++) { await dispatcher(c, { now: () => now }).run(); now = (await reload(m.id)).nextAttemptAt; }
    expect(keys).toEqual([`msg:${m.id}`, `msg:${m.id}`, `msg:${m.id}`]);
  });
});

describe("the daily allowance", () => {
  it("holds a message until tomorrow without using up an attempt, then sends it", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    const m = await message(org.id, box);
    await dispatcher(stub(async () => { throw new DailyLimitError("Daily limit reached for this account (400 a day)."); })).run();
    const held = await reload(m.id);
    expect(held).toMatchObject({ status: "queued", attempts: 0, errorCode: "limit", error: expect.stringMatching(/tomorrow/) });
    expect(held.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(new Date("2027-03-11T00:00:00Z").getTime());
    expect(held.nextAttemptAt.getTime()).toBeLessThan(new Date("2027-03-11T00:06:00Z").getTime());
    expect((await dispatcher(fakeConnectors(), { now: () => minutes(60) }).run()).claimed).toBe(0);
    expect((await dispatcher(fakeConnectors(), { now: () => new Date("2027-03-11T00:10:00Z") }).run()).accepted).toBe(1);
    expect((await reload(m.id)).attempts).toBe(1);
  });
  it("is enforced by the real quota wrapper: the 301st Outlook email of a day waits, and a retry of one already counted does not use a place", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id, { provider: "outlook" });
    const q = withQuota(prisma, fakeConnectors());
    const today = new Date(); const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));   // the quota counts by the real clock
    await prisma.connectionUsage.createMany({ data: Array.from({ length: 300 }, (_, i) => ({ orgId: org.id, connectionId: box, key: `used-${i}`, day })) });
    const fresh = await message(org.id, box, { provider: "outlook" }), counted = await message(org.id, box, { provider: "outlook" });
    await prisma.connectionUsage.update({ where: { connectionId_key: { connectionId: box, key: "used-0" } }, data: { key: `msg:${counted.id}` } });   // this one was counted on an earlier try
    await dispatcher(q).run();
    expect(await reload(fresh.id)).toMatchObject({ status: "queued", errorCode: "limit", attempts: 0 });
    expect(await reload(counted.id)).toMatchObject({ status: "accepted", attempts: 1 });
  }, 60_000);
});

describe("a worker that stopped", () => {
  it("does not send again what it left half done: the message is failed as unknown, for a person to decide", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), f = fakeConnectors();
    const stale = await message(org.id, box, { status: "sending", attempts: 1, lockedBy: "dead-worker", lockedUntil: minutes(-10) });
    const live = await message(org.id, box, { status: "sending", attempts: 1, lockedBy: "busy-worker", lockedUntil: minutes(4), nextAttemptAt: minutes(-1) });
    const r = await dispatcher(f).run();
    expect(r.unknown).toBe(1);
    expect(await reload(stale.id)).toMatchObject({ status: "failed", errorCode: "unknown_outcome", lockedUntil: null, lockedBy: null, error: expect.stringMatching(/cannot tell whether it went out/) });
    expect((await reload(live.id)).status).toBe("sending");            // its worker still holds it
    expect(f.calls).toHaveLength(0);
  });
  it("does not overwrite a decision someone else made while it was sending", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    const m = await message(org.id, box);
    await dispatcher(stub(async () => { await prisma.emailMessage.update({ where: { id: m.id }, data: { status: "failed", errorCode: "unknown_outcome", lockedBy: null, lockedUntil: null } }); return { id: "late" }; })).run();
    expect(await reload(m.id)).toMatchObject({ status: "failed", errorCode: "unknown_outcome", providerMessageId: null });
  });
});

describe("several workers", () => {
  it("never send the same message twice", async () => {
    const { org } = await seedOrg(prisma), boxes = await Promise.all([mailbox(org.id), mailbox(org.id), mailbox(org.id)]);
    const seen: string[] = [];
    const c = stub(async (_c, m) => { seen.push(m.key); await new Promise((r) => setTimeout(r, 5)); return { id: m.key }; });
    for (let i = 0; i < 30; i++) await message(org.id, boxes[i % 3]!, { subject: `s${i}` });
    await Promise.all([1, 2, 3].map((n) => dispatcher(c, { workerId: `w${n}`, batch: 4 }).run()));
    expect(seen).toHaveLength(30); expect(new Set(seen).size).toBe(30);
    expect(await prisma.emailMessage.count({ where: { status: "accepted" } })).toBe(30);
    expect(await prisma.emailMessage.count({ where: { attempts: { not: 1 } } })).toBe(0);
  }, 60_000);
  it("take each company's messages through that company's own mailbox", async () => {
    const a = await seedOrg(prisma, "A"), b = await seedOrg(prisma, "B"), boxA = await mailbox(a.org.id), boxB = await mailbox(b.org.id), f = fakeConnectors();
    await message(a.org.id, boxA); await message(b.org.id, boxB);
    await dispatcher(f).run();
    expect(f.calls.map((c) => c.connectionId).sort()).toEqual([boxA, boxB].sort());
  });
});

describe("stopping", () => {
  it("finishes what it took, takes nothing more, and reports", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id);
    for (let i = 0; i < 6; i++) await message(org.id, box, { subject: `s${i}`, nextAttemptAt: new Date(T0.getTime() - (10 - i) * 1000) });
    let d!: EmailDispatcher;
    const c = stub(async () => { d.stop(); return { id: "x" }; });
    d = dispatcher(c, { batch: 2 });
    const r = await d.run();
    expect(r.claimed).toBe(2);                                       // the first round was finished; no second round began
    expect(await prisma.emailMessage.count({ where: { status: "accepted" } })).toBe(2);
    expect(await prisma.emailMessage.count({ where: { status: "queued" } })).toBe(4);
    expect(await prisma.emailMessage.count({ where: { status: "sending" } })).toBe(0);
  });
});

describe("what it writes to the log", () => {
  it("is counts and ids: never an address, a subject, a body or an error's text", async () => {
    const { org } = await seedOrg(prisma), box = await mailbox(org.id), lines: string[] = [];
    const log = (l: string, m: string, f?: object) => { lines.push(JSON.stringify([l, m, f ?? {}])); };
    await message(org.id, box, { toAddresses: ["secret.person@private.example"], subject: "Confidential: merger", bodyText: "the secret body", bodyHtml: "<p>the secret body</p>" });
    await message(org.id, box, { toAddresses: ["reject@x.example"], subject: "Another subject" });
    await message(org.id, box, { status: "sending", lockedUntil: minutes(-5), subject: "Stale subject" });
    await dispatcher(fakeConnectors(), { log }).run();
    const all = lines.join("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of ["secret.person", "private.example", "Confidential", "merger", "secret body", "reject@", "Another subject", "Stale subject", "orders@musab", "The provider refused"]) expect(all).not.toContain(secret);
  });
});
