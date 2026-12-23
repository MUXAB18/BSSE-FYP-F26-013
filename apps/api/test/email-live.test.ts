import { TEST_DATABASE_URL } from "@exora/db/testing";
import type { PrismaClient } from "@exora/db";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { api, config, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

/** The live email screens: a database trigger announces every change, the API pushes a small note over a WebSocket to those allowed to see the row. */
let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>, live: NestFastifyApplication, port: number;
beforeAll(async () => {
  rig = await startRig(); prisma = rig.prisma; A = api(rig);
  live = await createApp(prisma, { ...config, liveDatabaseUrl: TEST_DATABASE_URL });
  await live.listen(0, "127.0.0.1");
  port = (live.getHttpServer().address() as { port: number }).port;
  await new Promise((r) => setTimeout(r, 400));          // the listener connects after boot
});
afterAll(async () => { await live.close(); await stopRig(rig); });
beforeEach(() => reset(rig));

const as = (w: Who) => ({ token: w.token, org: w.orgId });
const ticketFor = async (w: Who) => { const r = await live.inject({ method: "POST", url: "/v1/email/live/ticket", headers: { authorization: `Bearer ${w.token}`, "x-org-id": w.orgId } }); expect(r.statusCode).toBe(200); return r.json() as { ticket: string; url: string; live: boolean }; };

interface Tap { notes: Record<string, unknown>[]; raw: string[]; close(): void; next(pred: (n: Record<string, unknown>) => boolean, ms?: number): Promise<Record<string, unknown>>; quiet(ms: number, pred?: (n: Record<string, unknown>) => boolean): Promise<boolean> }
async function open(w: Who, o: { origin?: string; ticket?: string } = {}): Promise<Tap> {
  const t = o.ticket ?? (await ticketFor(w)).ticket;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/email/live?ticket=${encodeURIComponent(t)}`, o.origin ? { origin: o.origin } : {});
  const tap: Tap = {
    notes: [], raw: [], close: () => ws.terminate(),
    next: (pred, ms = 3000) => new Promise((res, rej) => {
      const hit = tap.notes.find(pred); if (hit) return res(hit);
      const to = setTimeout(() => rej(new Error("no matching note")), ms);
      ws.on("message", () => { const h = tap.notes.find(pred); if (h) { clearTimeout(to); res(h); } });
    }),
    quiet: async (ms, pred = () => true) => { const before = tap.notes.filter(pred).length; await new Promise((r) => setTimeout(r, ms)); return tap.notes.filter(pred).length === before; },
  };
  ws.on("message", (d) => { const s = d.toString(); tap.raw.push(s); tap.notes.push(JSON.parse(s)); });
  await new Promise<void>((res, rej) => { ws.once("open", () => res()); ws.once("error", rej); ws.once("unexpected-response", (_q, r) => rej(new Error(`HTTP ${r.statusCode}`))); });
  await tap.next((n) => n.type === "ready");
  return tap;
}
const mkMessage = (orgId: string, createdBy: string | null, over: Record<string, unknown> = {}) => prisma.emailMessage.create({ data: { orgId, provider: "gmail", fromAddress: "boss@private-company.example", toAddresses: ["buyer@secret-buyer.example"], subject: "Confidential order price", bodyHtml: "<p>secret body</p>", bodyText: "secret body", status: "queued", createdBy, ...over } as never });
const isMsg = (id: string) => (n: Record<string, unknown>) => n.type === "message" && n.id === id;

describe("the live email socket", () => {
  it("hands a ticket only to someone signed in who may read email", async () => {
    const o = await A.signup("Owner");
    const t = await ticketFor(o); expect(t.url).toBe("wss://api.test/v1/email/live"); expect(t.live).toBe(true);
    expect((await live.inject({ method: "POST", url: "/v1/email/live/ticket" })).statusCode).toBe(401);
  });

  it("refuses a missing, forged, reused or foreign-origin connection", async () => {
    const o = await A.signup("Owner");
    await expect(open(o, { ticket: "nonsense" })).rejects.toThrow("HTTP 401");
    const { ticket } = await ticketFor(o);
    const first = await open(o, { ticket });
    await expect(open(o, { ticket })).rejects.toThrow("HTTP 401");           // one use each
    first.close();
    await expect(open(o, { origin: "https://evil.example" })).rejects.toThrow("HTTP 403");   // another website cannot open it for a visitor
    const ok = await open(o, { origin: config.webBaseUrl }); ok.close();
  });

  it("tells the screen about a message the moment its status changes, with no private content", async () => {
    const o = await A.signup("Owner"), tap = await open(o);
    const m = await mkMessage(o.orgId, o.userId);
    expect(await tap.next(isMsg(m.id))).toMatchObject({ type: "message", op: "INSERT", status: "queued" });
    await prisma.emailMessage.update({ where: { id: m.id }, data: { status: "sending", lockedUntil: new Date(Date.now() + 60_000), attempts: 1 } });
    await tap.next((n) => isMsg(m.id)(n) && n.status === "sending");
    await prisma.emailMessage.update({ where: { id: m.id }, data: { status: "accepted", acceptedAt: new Date() } });
    await tap.next((n) => isMsg(m.id)(n) && n.status === "accepted");
    const all = tap.raw.join("");
    for (const secret of ["private-company", "secret-buyer", "Confidential", "secret body"]) expect(all).not.toContain(secret);
    tap.close();
  });

  it("stays quiet when only a lease is renewed", async () => {
    const o = await A.signup("Owner"), m = await mkMessage(o.orgId, o.userId, { status: "sending" }), tap = await open(o);
    await prisma.emailMessage.update({ where: { id: m.id }, data: { lockedUntil: new Date(Date.now() + 90_000), lockedBy: "w1" } });
    expect(await tap.quiet(500, isMsg(m.id))).toBe(true);
    tap.close();
  });

  it("tells the screen when a mailbox is added, changes or is removed", async () => {
    const o = await A.signup("Owner"), tap = await open(o), id = randomUUID();
    await prisma.connection.create({ data: { id, orgId: o.orgId, provider: "gmail", label: "Gmail", externalId: `${id}@gmail.example`, status: "connected", ownerUserId: o.userId, createdBy: o.userId } as never });
    await tap.next((n) => n.type === "account" && n.id === id && n.op === "INSERT");
    await prisma.connection.update({ where: { id }, data: { status: "needs_attention" } });
    await tap.next((n) => n.type === "account" && n.id === id && n.status === "needs_attention");
    await prisma.connection.delete({ where: { id } });
    await tap.next((n) => n.type === "account" && n.id === id && n.op === "DELETE");
    tap.close();
  });

  it("does not tell another company anything", async () => {
    const a = await A.signup("Alpha"), b = await A.signup("Beta"), ta = await open(a), tb = await open(b);
    const m = await mkMessage(a.orgId, a.userId);
    await ta.next(isMsg(m.id));
    expect(await tb.quiet(500, isMsg(m.id))).toBe(true);
    ta.close(); tb.close();
  });

  it("shows a member only their own messages and drafts, and the owner everything but other people's drafts", async () => {
    const o = await A.signup("Owner"), mem = await A.addMember(o, "manager", "Mia"), to = await open(o), tm = await open(mem);
    const theirs = await mkMessage(o.orgId, o.userId), draft = await mkMessage(o.orgId, mem.userId, { status: "draft" }), hers = await mkMessage(o.orgId, mem.userId);
    await to.next(isMsg(theirs.id)); await to.next(isMsg(hers.id));          // the owner sees the company's sent mail
    await tm.next(isMsg(draft.id)); await tm.next(isMsg(hers.id));
    expect(await to.quiet(400, isMsg(draft.id))).toBe(true);                   // but not someone else's draft
    expect(await tm.quiet(400, isMsg(theirs.id))).toBe(true);                  // and a member does not see the owner's mail
    to.close(); tm.close();
  });
});
