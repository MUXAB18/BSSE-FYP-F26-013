import { decryptSecret, type PrismaClient } from "@exora/db";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { signState } from "../src/security";
import { api, config, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const KEY = Buffer.alloc(32, 7);
const as = (w: Who) => ({ token: w.token, org: w.orgId });
const callback = (q: Record<string, string>) => rig.app.inject({ method: "GET", url: `/v1/connections/oauth/callback?${new URLSearchParams(q)}` });
const secretOf = async (id: string) => { const r = await prisma.connection.findUniqueOrThrow({ where: { id } }); return { row: r, secret: r.secretEnc ? decryptSecret<Record<string, string>>(KEY, r.secretEnc, id) : null }; };
const smtpBody = (over: object = {}) => ({ label: "Orders mailbox", host: "smtp.musab.example", port: 587, security: "starttls", user: "orders@musab.example", pass: "s3cret-pass", from: "orders@musab.example", ...over });
/** A working mailbox, made directly: ordinary members connect with Google or Microsoft, which the worker finishes, so tests that are about who may see or use a mailbox start from one that already exists. */
const mkBox = async (orgId: string, ownerUserId: string | null, over: Record<string, unknown> = {}) => {
  const id = randomUUID(), { encryptSecret } = await import("@exora/db");
  return prisma.connection.create({ data: { id, orgId, provider: "gmail", label: "Gmail", externalId: `${id}@gmail.example`, status: "connected", ownerUserId, secretEnc: encryptSecret(KEY, { refreshToken: "RT" }, id), meta: { email: `${id.slice(0, 6)}@gmail.example` }, scopes: [], ...over } as never });
};
const setConnected = (id: string) => prisma.connection.update({ where: { id }, data: { status: "connected", lastError: null } });
/** Starts a sign-in in fake mode and returns the pieces a browser would carry. */
async function startSignIn(w: Who, provider = "gmail", body: object = {}) {
  const r = await A.call("POST", `/v1/email/accounts/oauth/${provider}/start`, { ...as(w), body });
  expect(r.statusCode).toBe(200);
  const j = r.json(), u = new URL(j.authorizeUrl);
  return { ...j, code: u.searchParams.get("code")!, state: u.searchParams.get("state")! } as { authorizeUrl: string; pendingId: string; nonce: string; fake: boolean; code: string; state: string };
}

describe("who may use the mailbox screens", () => {
  it("needs a sign-in, and a company role that holds the email permissions", async () => {
    const o = await A.signup("Musab"), sup = await A.addMember(o, "supervisor", "Sana"), wk = await A.addMember(o, "worker", "Waqar");
    expect((await A.call("GET", "/v1/email/accounts")).statusCode).toBe(401);
    for (const w of [sup, wk]) {
      expect((await A.call("GET", "/v1/email/accounts", as(w))).statusCode).toBe(403);
      expect((await A.call("GET", "/v1/email/setup", as(w))).statusCode).toBe(403);
      expect((await A.call("POST", "/v1/email/accounts/oauth/gmail/start", { ...as(w), body: {} })).statusCode).toBe(403);
      expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(w), body: smtpBody() })).statusCode).toBe(403);
    }
    expect((await A.call("GET", "/v1/email/accounts", as(o))).statusCode).toBe(200);
  });
  it("a manager connects their own Google or Microsoft account, but not one the whole company shares, and never a mail server by hand", async () => {
    const o = await A.signup("Musab"), m = await A.addMember(o, "manager", "Usman");
    expect((await A.call("POST", "/v1/email/accounts/oauth/gmail/start", { ...as(m), body: {} })).statusCode).toBe(200);
    expect((await A.call("POST", "/v1/email/accounts/oauth/outlook/start", { ...as(m), body: { scope: "personal" } })).statusCode).toBe(200);
    const shared = await A.call("POST", "/v1/email/accounts/oauth/gmail/start", { ...as(m), body: { scope: "shared" } });
    expect(shared.statusCode).toBe(403);
    expect(shared.json().title).toMatch(/company owner/);
    // Host, port and password are technical settings: administrator only, so an ordinary user cannot even try.
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(m), body: smtpBody() })).statusCode).toBe(403);
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(m), body: smtpBody({ scope: "shared" }) })).statusCode).toBe(403);
    expect(await prisma.connection.count({ where: { provider: "email_smtp" } })).toBe(0);
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(o), body: smtpBody({ host: "smtp.other.example", scope: "shared" }) })).statusCode).toBe(201);
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(o), body: smtpBody({ host: "smtp.mine.example" }) })).statusCode).toBe(201);
  });
});

describe("what this server is set up for", () => {
  it("says which providers can sign in, and names the missing settings when one cannot", async () => {
    const o = await A.signup("Musab");
    expect((await A.call("GET", "/v1/email/setup", as(o))).json()).toEqual({ gmail: true, outlook: true, fake: true });
    const real = await createApp(prisma, { ...config, oauth: { redirectUri: "https://api.test/cb", google: { clientId: "gid" } } });
    const h = { authorization: `Bearer ${o.token}`, "x-org-id": o.orgId };
    expect((await real.inject({ method: "GET", url: "/v1/email/setup", headers: h })).json()).toEqual({ gmail: true, outlook: false, fake: false });
    const r = await real.inject({ method: "POST", url: "/v1/email/accounts/oauth/outlook/start", headers: h, payload: {} });
    expect(r.statusCode).toBe(409);
    expect(JSON.stringify(r.json())).toMatch(/MICROSOFT_CLIENT_ID/);                  // the administrator is told what to set
    expect(await prisma.connection.count()).toBe(0);                                  // nothing was left behind
    const m = await A.addMember(o, "manager", "Usman");                               // an ordinary user is told in plain words, with no setting names
    const plain = await real.inject({ method: "POST", url: "/v1/email/accounts/oauth/gmail/start", headers: { authorization: `Bearer ${m.token}`, "x-org-id": m.orgId }, payload: {} });
    expect(plain.statusCode).toBe(200);                                                // Google is set up here
    const noMs = await real.inject({ method: "POST", url: "/v1/email/accounts/oauth/outlook/start", headers: { authorization: `Bearer ${m.token}`, "x-org-id": m.orgId }, payload: {} });
    expect(noMs.statusCode).toBe(409);
    expect(noMs.json().title).toMatch(/not available yet/);
    expect(JSON.stringify(noMs.json())).not.toMatch(/MICROSOFT|CLIENT|\.env|docs\//);
    await real.close();
  });
  it("builds Google's address asking only to send mail, with PKCE and a refresh token", async () => {
    const o = await A.signup("Musab");
    const real = await createApp(prisma, { ...config, oauth: { redirectUri: "https://api.test/cb", google: { clientId: "gid", redirectUri: "https://api.test/google-cb" } } });
    const r = await real.inject({ method: "POST", url: "/v1/email/accounts/oauth/gmail/start", headers: { authorization: `Bearer ${o.token}`, "x-org-id": o.orgId }, payload: {} });
    const j = r.json(), u = new URL(j.authorizeUrl);
    expect(u.host).toBe("accounts.google.com"); expect(u.pathname).toBe("/o/oauth2/v2/auth");
    expect(u.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.send openid email");
    expect(u.searchParams.get("client_id")).toBe("gid"); expect(u.searchParams.get("redirect_uri")).toBe("https://api.test/google-cb");
    expect(u.searchParams.get("access_type")).toBe("offline"); expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("response_type")).toBe("code"); expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    const { secret } = await secretOf(j.pendingId);                                    // the challenge is the hash of the verifier we kept
    expect(u.searchParams.get("code_challenge")).toBe(createHash("sha256").update(secret!.codeVerifier!).digest("base64url"));
    expect(secret!.codeVerifier!.length).toBeGreaterThanOrEqual(43);
    expect(JSON.stringify(j)).not.toContain(secret!.codeVerifier!);                  // the verifier never leaves
    await real.close();
  });
  it("builds Microsoft's address for the chosen tenant, asking only to send mail and read the profile", async () => {
    const o = await A.signup("Musab");
    const real = await createApp(prisma, { ...config, oauth: { redirectUri: "https://api.test/cb", microsoft: { clientId: "mid", tenant: "organizations" } } });
    const r = await real.inject({ method: "POST", url: "/v1/email/accounts/oauth/outlook/start", headers: { authorization: `Bearer ${o.token}`, "x-org-id": o.orgId }, payload: {} });
    const u = new URL(r.json().authorizeUrl);
    expect(u.host).toBe("login.microsoftonline.com"); expect(u.pathname).toBe("/organizations/oauth2/v2.0/authorize");
    expect(u.searchParams.get("scope")).toBe("Mail.Send User.Read offline_access");
    expect(u.searchParams.get("client_id")).toBe("mid"); expect(u.searchParams.get("redirect_uri")).toBe("https://api.test/cb");
    expect(u.searchParams.get("prompt")).toBe("select_account"); expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("scope")).not.toMatch(/Mail\.Read|MailboxSettings|Files|Calendars/);
    await real.close();
  });
});

describe("signing in to Gmail or Outlook", () => {
  it("runs the whole round trip: pending connection, parked code, finish by the same person, exchange queued", async () => {
    const o = await A.signup("Musab");
    const s = await startSignIn(o, "gmail");
    // 1. Started: a pending connection owned by the person, holding the PKCE secret and only a hash of the nonce.
    const started = await secretOf(s.pendingId);
    expect(started.row).toMatchObject({ provider: "gmail", status: "needs_attention", ownerUserId: o.userId, createdBy: o.userId, externalId: `pending-${s.pendingId}` });
    expect(started.row.meta).toEqual({ phase: "awaiting_code" });
    expect(started.secret).toMatchObject({ codeVerifier: expect.any(String), nonceHash: createHash("sha256").update(s.nonce).digest("hex") });
    expect(started.row.secretEnc).not.toContain(s.nonce);
    expect((await A.call("GET", "/v1/email/accounts", as(o))).json()).toMatchObject([{ id: s.pendingId, phase: "connecting", scope: "personal", mine: true }]);
    // 2. The provider sends the browser back: the code is parked, nothing is linked, no job is queued.
    const back = await callback({ code: s.code, state: s.state });
    expect(back.statusCode).toBe(303);
    expect(back.headers.location).toBe(`https://web.test/settings?tab=email&pending=${s.pendingId}&provider=gmail`);
    const parked = await secretOf(s.pendingId);
    expect(parked.row.meta).toEqual({ phase: "awaiting_finish" });
    expect(parked.secret).toMatchObject({ code: s.code, codeVerifier: started.secret!.codeVerifier });
    expect(await prisma.outbox.count({ where: { topic: "connection.exchange" } })).toBe(0);
    // 3. The person finishes from the window that started: the exchange is queued, and only what the worker needs is kept.
    const fin = await A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(o), body: { pendingId: s.pendingId, nonce: s.nonce } });
    expect(fin.statusCode).toBe(202);
    expect(fin.json()).toMatchObject({ id: s.pendingId, phase: "connecting", provider: "gmail" });
    const done = await secretOf(s.pendingId);
    expect(done.row.meta).toEqual({ phase: "exchanging" });
    expect(done.secret).toEqual({ code: s.code, codeVerifier: started.secret!.codeVerifier });      // the nonce hash is gone
    expect(await prisma.outbox.findMany({ where: { topic: "connection.exchange" } })).toMatchObject([{ aggregateId: s.pendingId }]);
    expect((await prisma.auditLog.findMany({ where: { entityId: s.pendingId }, orderBy: { id: "asc" } })).map((x) => x.action)).toEqual(["email.signin_started", "email.signin_returned", "email.signin_finished"]);
  });

  it("a sign-in link works once", async () => {
    const o = await A.signup("Musab"), s = await startSignIn(o);
    expect((await callback({ code: s.code, state: s.state })).headers.location).toMatch(/pending=/);
    const again = await callback({ code: "another-code", state: s.state });
    expect(again.headers.location).toMatch(/error=.*already%20used/);
    expect((await secretOf(s.pendingId)).secret!.code).toBe(s.code);                    // the second code did not replace the first
  });

  it("two arrivals at once: one wins", async () => {
    const o = await A.signup("Musab"), s = await startSignIn(o);
    const both = await Promise.all([callback({ code: "c1", state: s.state }), callback({ code: "c2", state: s.state })]);
    expect(both.filter((r) => /pending=/.test(String(r.headers.location)))).toHaveLength(1);
    expect(both.filter((r) => /error=/.test(String(r.headers.location)))).toHaveLength(1);
  });

  it("refuses a forged, expired, wrong-provider or someone-else's state, and a cancelled sign-in removes the pending connection", async () => {
    const o = await A.signup("Musab"), s = await startSignIn(o);
    const forged = await signState("another-secret-another-secret-another-secret", { orgId: o.orgId, userId: o.userId, provider: "gmail", pid: s.pendingId });
    expect((await callback({ code: "x", state: forged })).headers.location).toMatch(/error=/);
    expect((await callback({ code: "x", state: "garbage" })).headers.location).toMatch(/error=/);
    expect((await secretOf(s.pendingId)).row.meta).toEqual({ phase: "awaiting_code" });    // untouched by all of those
    const other = await A.addMember(o, "manager", "Usman");
    const notTheirs = await signState(config.jwtSecret, { orgId: o.orgId, userId: other.userId, provider: "gmail", pid: s.pendingId });
    expect((await callback({ code: "x", state: notTheirs })).headers.location).toMatch(/error=/);
    const wrongProvider = await signState(config.jwtSecret, { orgId: o.orgId, userId: o.userId, provider: "outlook", pid: s.pendingId });
    expect((await callback({ code: "x", state: wrongProvider })).headers.location).toMatch(/error=/);
    const noRow = await signState(config.jwtSecret, { orgId: o.orgId, userId: o.userId, provider: "gmail", pid: randomUUID() });
    expect((await callback({ code: "x", state: noRow })).headers.location).toMatch(/error=/);
    expect((await secretOf(s.pendingId)).row.meta).toEqual({ phase: "awaiting_code" });
    expect((await callback({ state: s.state, error: "access_denied" })).headers.location).toMatch(/cancelled/);
    expect(await prisma.connection.count()).toBe(0);
  });

  it("a state from one company cannot park a code on another company's pending connection", async () => {
    const a = await A.signup("Musab"), b = await A.signup("Other", "other@example.test", "Other Sports");
    const s = await startSignIn(a);
    const crossed = await signState(config.jwtSecret, { orgId: b.orgId, userId: b.userId, provider: "gmail", pid: s.pendingId });
    expect((await callback({ code: "x", state: crossed })).headers.location).toMatch(/error=/);
    expect((await secretOf(s.pendingId)).row.meta).toEqual({ phase: "awaiting_code" });
  });

  describe("finishing", () => {
    it("is refused for a wrong nonce, which also ends that sign-in so it cannot be guessed at", async () => {
      const o = await A.signup("Musab"), s = await startSignIn(o);
      await callback({ code: s.code, state: s.state });
      const r = await A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(o), body: { pendingId: s.pendingId, nonce: "x".repeat(43) } });
      expect(r.statusCode).toBe(403);
      expect(await prisma.connection.count()).toBe(0);
      expect(await prisma.outbox.count({ where: { topic: "connection.exchange" } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { action: "email.signin_refused" } })).toBe(1);
      expect((await A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(o), body: { pendingId: s.pendingId, nonce: s.nonce } })).statusCode).toBe(404);   // even the right nonce is too late
    });
    it("is refused for anyone but the person who started, even with the right nonce", async () => {
      const o = await A.signup("Musab"), other = await A.addMember(o, "manager", "Usman"), s = await startSignIn(o);
      await callback({ code: s.code, state: s.state });
      expect((await A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(other), body: { pendingId: s.pendingId, nonce: s.nonce } })).statusCode).toBe(404);
      expect((await secretOf(s.pendingId)).row.meta).toEqual({ phase: "awaiting_finish" });
    });
    it("is refused from another company", async () => {
      const a = await A.signup("Musab"), b = await A.signup("Other", "other@example.test", "Other Sports"), s = await startSignIn(a);
      await callback({ code: s.code, state: s.state });
      expect((await A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(b), body: { pendingId: s.pendingId, nonce: s.nonce } })).statusCode).toBe(404);
    });
    it("cannot be done before the provider has sent the person back, or twice", async () => {
      const o = await A.signup("Musab"), s = await startSignIn(o);
      const finish = () => A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(o), body: { pendingId: s.pendingId, nonce: s.nonce } });
      expect((await finish()).statusCode).toBe(409);
      await callback({ code: s.code, state: s.state });
      expect((await finish()).statusCode).toBe(202);
      expect((await finish()).statusCode).toBe(409);
      expect(await prisma.outbox.count({ where: { topic: "connection.exchange" } })).toBe(1);
    });
    it("asks for the right things", async () => {
      const o = await A.signup("Musab");
      for (const body of [{}, { pendingId: "nope", nonce: "x".repeat(30) }, { pendingId: randomUUID(), nonce: "short" }, { pendingId: randomUUID(), nonce: "x".repeat(30), extra: 1 }]) expect((await A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(o), body })).statusCode).toBe(400);
      expect((await A.call("POST", "/v1/email/accounts/oauth/finish", { ...as(o), body: { pendingId: randomUUID(), nonce: "x".repeat(30) } })).statusCode).toBe(404);
    });
  });

  it("starts Outlook the same way, and a shared mailbox for the owner", async () => {
    const o = await A.signup("Musab"), s = await startSignIn(o, "outlook", { scope: "shared" });
    expect((await secretOf(s.pendingId)).row).toMatchObject({ provider: "outlook", ownerUserId: null, createdBy: o.userId });
    expect((await A.call("GET", "/v1/email/accounts", as(o))).json()[0]).toMatchObject({ provider: "outlook", scope: "shared", mine: false, canManage: true });
  });
  it("only mailbox providers sign in through here", async () => {
    const o = await A.signup("Musab");
    for (const p of ["telegram_bot", "google_sheets", "email_smtp", "nonsense"]) expect((await A.call("POST", `/v1/email/accounts/oauth/${p}/start`, { ...as(o), body: {} })).statusCode).toBe(400);
  });
  it("limits how many sign-ins one person can leave waiting", async () => {
    const o = await A.signup("Musab");
    for (let i = 0; i < 5; i++) await startSignIn(o);
    expect((await A.call("POST", "/v1/email/accounts/oauth/gmail/start", { ...as(o), body: {} })).statusCode).toBe(429);
  });
  it("tidies sign-ins that were abandoned or failed long ago, but not ones being finished", async () => {
    const o = await A.signup("Musab"), s = await startSignIn(o);
    const old = (m: number) => new Date(Date.now() - m * 60_000);
    const mk = (over: object) => prisma.connection.create({ data: { orgId: o.orgId, provider: "gmail", label: "x", status: "needs_attention", scopes: [], meta: {}, ...over } as never });
    const abandoned = await mk({ externalId: "pending-a", secretEnc: "x", meta: { phase: "awaiting_finish" }, createdAt: old(30), createdBy: o.userId });
    const failedOld = await mk({ externalId: "pending-b", secretEnc: null, createdAt: old(90), createdBy: o.userId });
    const failedNew = await mk({ externalId: "pending-c", secretEnc: null, createdAt: old(5), createdBy: o.userId });
    const exchanging = await mk({ externalId: "pending-d", secretEnc: "x", meta: { phase: "exchanging" }, createdAt: old(30), createdBy: o.userId });
    const ids = (await A.call("GET", "/v1/email/accounts", as(o))).json().map((x: { id: string }) => x.id);
    expect(ids).toContain(s.pendingId); expect(ids).toContain(failedNew.id); expect(ids).toContain(exchanging.id);
    expect(ids).not.toContain(abandoned.id); expect(ids).not.toContain(failedOld.id);
    expect((await A.call("GET", "/v1/email/accounts", as(o))).json().find((x: { id: string }) => x.id === failedNew.id).phase).toBe("failed");
  });
});

describe("SMTP mailboxes", () => {
  it("keeps the password encrypted, never returns it, and queues a check", async () => {
    const o = await A.signup("Musab");
    const r = await A.call("POST", "/v1/email/accounts/smtp", { ...as(o), body: smtpBody({ senderName: "Musab Industries" }) });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(JSON.stringify(j)).not.toContain("s3cret-pass");
    expect(j).toMatchObject({ provider: "email_smtp", label: "Orders mailbox", address: "orders@musab.example", senderName: "Musab Industries", status: "needs_attention", phase: "connecting", issue: null, detail: "Not checked yet", scope: "personal", mine: true, canManage: true, isDefault: false, dailyLimit: 200 });
    const { row, secret } = await secretOf(j.id);
    expect(row.secretEnc).not.toContain("s3cret-pass");
    expect(secret).toEqual({ host: "smtp.musab.example", port: "587", security: "starttls", user: "orders@musab.example", pass: "s3cret-pass", from: "orders@musab.example" });
    expect(row).toMatchObject({ ownerUserId: o.userId, senderName: "Musab Industries" });
    expect(JSON.stringify(row.meta)).not.toContain("s3cret"); expect(row.meta).toMatchObject({ host: "smtp.musab.example", security: "starttls", email: "orders@musab.example" });
    expect(await prisma.outbox.findMany({ where: { topic: "connection.check" } })).toMatchObject([{ aggregateId: j.id }]);
    expect(await prisma.auditLog.count({ where: { action: "email.account_added" } })).toBe(1);
    expect(JSON.stringify((await prisma.auditLog.findMany()).map((x) => x.meta))).not.toContain("s3cret");
  });
  it.each([
    ["an address instead of a name", { host: "10.0.0.5" }], ["localhost", { host: "localhost" }], ["a host with a port inside", { host: "smtp.musab.example:25" }],
    ["a port that is not a mail port", { port: 6379 }], ["no security choice", { security: undefined }], ["no password", { pass: "" }],
    ["an unknown field", { oops: true }], ["a bad from address", { from: "nobody" }], ["a name that is too long", { label: "x".repeat(81) }],
  ])("refuses %s", async (_n, over) => {
    const o = await A.signup("Musab");
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(o), body: smtpBody(over) })).statusCode).toBe(400);
    expect(await prisma.connection.count()).toBe(0);
  });
  it("will not add the same mailbox twice, but another company can", async () => {
    const a = await A.signup("Musab"), b = await A.signup("Other", "other@example.test", "Other Sports");
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(a), body: smtpBody() })).statusCode).toBe(201);
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(a), body: smtpBody() })).statusCode).toBe(409);
    expect((await A.call("POST", "/v1/email/accounts/smtp", { ...as(b), body: smtpBody() })).statusCode).toBe(201);
  });
});

describe("whose mailbox is whose", () => {
  async function team() {
    const owner = await A.signup("Musab"), m1 = await A.addMember(owner, "manager", "Usman"), m2 = await A.addMember(owner, "manager", "Hira");
    const mine = await mkBox(owner.orgId, m1.userId, { label: "Usman's" });
    const shared = await mkBox(owner.orgId, null, { label: "Company" });
    return { owner, m1, m2, mine, shared };
  }
  it("shows each person the shared mailboxes and their own, and the owner everything", async () => {
    const { owner, m1, m2, mine, shared } = await team();
    const ids = async (w: Who) => (await A.call("GET", "/v1/email/accounts", as(w))).json().map((x: { id: string }) => x.id).sort();
    expect(await ids(m1)).toEqual([mine.id, shared.id].sort());
    expect(await ids(m2)).toEqual([shared.id]);                                          // Hira cannot see Usman's mailbox
    expect(await ids(owner)).toEqual([mine.id, shared.id].sort());
    const seenByOwner = (await A.call("GET", "/v1/email/accounts", as(owner))).json().find((x: { id: string }) => x.id === mine.id);
    expect(seenByOwner).toMatchObject({ mine: false, canManage: true, scope: "personal" });
    const seenByHira = (await A.call("GET", "/v1/email/accounts", as(m2))).json()[0];
    expect(seenByHira).toMatchObject({ scope: "shared", mine: false, canManage: false });
  });
  it("hides someone else's pending sign-in from other members, but the owner of the sign-in sees it", async () => {
    const { m1, m2 } = await team();
    const s = await startSignIn(m1, "outlook");
    expect((await A.call("GET", "/v1/email/accounts", as(m2))).json().map((x: { id: string }) => x.id)).not.toContain(s.pendingId);
    expect((await A.call("GET", "/v1/email/accounts", as(m1))).json().map((x: { id: string }) => x.id)).toContain(s.pendingId);
  });
  it("lets a member change and remove only their own, a manager nothing shared, and the owner anything", async () => {
    const { owner, m1, m2, mine, shared } = await team();
    const patch = (w: Who, id: string, body: object) => A.call("PATCH", `/v1/email/accounts/${id}`, { ...as(w), body });
    expect((await patch(m2, mine.id, { label: "Hijacked" })).statusCode).toBe(404);      // Hira cannot even tell it exists
    expect((await A.call("DELETE", `/v1/email/accounts/${mine.id}`, as(m2))).statusCode).toBe(404);
    expect((await patch(m1, shared.id, { label: "Mine now" })).statusCode).toBe(403);    // a shared one is the owner's to change
    expect((await A.call("DELETE", `/v1/email/accounts/${shared.id}`, as(m1))).statusCode).toBe(403);
    expect((await A.call("POST", `/v1/email/accounts/${shared.id}/check`, as(m1))).statusCode).toBe(403);
    expect((await patch(m1, mine.id, { label: "Usman's laptop" })).json()).toMatchObject({ label: "Usman's laptop" });
    expect((await patch(owner, shared.id, { label: "Company mail" })).json()).toMatchObject({ label: "Company mail" });
    expect((await A.call("DELETE", `/v1/email/accounts/${mine.id}`, as(owner))).statusCode).toBe(204);
    expect((await prisma.connection.findMany()).map((c) => c.id)).toEqual([shared.id]);
  });
  it("does not reach into other companies", async () => {
    const a = await A.signup("Musab"), b = await A.signup("Other", "other@example.test", "Other Sports");
    const mine = (await A.call("POST", "/v1/email/accounts/smtp", { ...as(a), body: smtpBody() })).json();
    expect((await A.call("GET", "/v1/email/accounts", as(b))).json()).toEqual([]);
    expect((await A.call("PATCH", `/v1/email/accounts/${mine.id}`, { ...as(b), body: { label: "x" } })).statusCode).toBe(404);
    expect((await A.call("DELETE", `/v1/email/accounts/${mine.id}`, as(b))).statusCode).toBe(404);
    expect((await A.call("GET", "/v1/email/accounts", { token: b.token, org: a.orgId })).statusCode).toBe(403);   // not a member of that company
  });
});

describe("the reconnect notice", () => {
  const status = async (w: Who) => (await A.call("GET", "/v1/email/status", as(w))).json();
  it("says nothing is connected yet, then that a person can send, then which account needs them back, in plain words", async () => {
    const o = await A.signup("Musab"), m = await A.addMember(o, "manager", "Usman");
    expect(await status(m)).toEqual({ canSend: false, accounts: 0, problems: [] });
    const mine = await mkBox(o.orgId, m.userId, { label: "Usman's Gmail" });
    expect(await status(m)).toEqual({ canSend: true, accounts: 1, problems: [] });
    await prisma.connection.update({ where: { id: mine.id }, data: { status: "needs_attention", lastError: "invalid_grant: Token has been expired or revoked." } });
    const s = await status(m);
    expect(s).toMatchObject({ canSend: false, accounts: 1 });
    expect((await A.call("GET", "/v1/email/accounts", as(m))).json()[0]).toMatchObject({ status: "needs_attention", phase: "ready" });   // it worked once; the sign-in itself did not fail
    expect(s.problems).toEqual([{ id: mine.id, label: "Usman's Gmail", provider: "gmail", issue: { message: "Your Gmail connection needs to be refreshed. Please reconnect your account.", action: "reconnect", actionLabel: expect.any(String) } }]);
    expect(JSON.stringify(s)).not.toMatch(/invalid_grant|token has been/i);
  });
  it("counts only what the person can see, and not a sign-in that has not finished", async () => {
    const o = await A.signup("Musab"), m = await A.addMember(o, "manager", "Usman"), m2 = await A.addMember(o, "manager", "Hira");
    await mkBox(o.orgId, m.userId, { label: "Usman's", status: "needs_attention", lastError: "x" });
    const shared = await mkBox(o.orgId, null);
    await startSignIn(m2);                                                              // Hira is half-way through connecting one
    expect(await status(m2)).toEqual({ canSend: true, accounts: 1, problems: [] });      // only the shared one: not Usman's, not her own pending one
    expect((await status(m)).accounts).toBe(2);
    expect(shared.id).toBeTruthy();
  });
  it("is for people who can read email, and needs a sign-in", async () => {
    const o = await A.signup("Musab"), s = await A.addMember(o, "supervisor", "Sana");
    expect((await A.call("GET", "/v1/email/status", { body: undefined })).statusCode).toBe(401);
    expect((await A.call("GET", "/v1/email/status", as(s))).statusCode).toBe(403);
  });
});

describe("the default mailbox", () => {
  it("is one for each person and one for the company, moves when another is chosen, and must be working", async () => {
    const o = await A.signup("Musab");
    const mk = async (host: string, scope: string) => (await A.call("POST", "/v1/email/accounts/smtp", { ...as(o), body: smtpBody({ host, scope, label: host }) })).json();
    const p1 = await mk("smtp.a.example", "personal"), p2 = await mk("smtp.b.example", "personal"), s1 = await mk("smtp.c.example", "shared"), s2 = await mk("smtp.d.example", "shared");
    const setDefault = (id: string) => A.call("PATCH", `/v1/email/accounts/${id}`, { ...as(o), body: { isDefault: true } });
    expect((await setDefault(p1.id)).statusCode).toBe(409);                              // not checked yet, so not working
    for (const x of [p1, p2, s1, s2]) await setConnected(x.id);
    expect((await setDefault(p1.id)).json().isDefault).toBe(true);
    expect((await setDefault(s1.id)).json().isDefault).toBe(true);
    expect((await setDefault(p2.id)).json().isDefault).toBe(true);                       // moves from p1
    expect((await setDefault(s2.id)).json().isDefault).toBe(true);                       // moves from s1
    const defaults = (await prisma.connection.findMany({ where: { isDefault: true } })).map((c) => c.id).sort();
    expect(defaults).toEqual([p2.id, s2.id].sort());
    expect((await A.call("GET", "/v1/email/accounts", as(o))).json()[0].isDefault).toBe(true);     // defaults list first
    expect((await A.call("PATCH", `/v1/email/accounts/${p2.id}`, { ...as(o), body: { isDefault: false } })).json().isDefault).toBe(false);
  });
  it("renames, sets the sender name and clears it", async () => {
    const o = await A.signup("Musab"), x = (await A.call("POST", "/v1/email/accounts/smtp", { ...as(o), body: smtpBody() })).json();
    const r = await A.call("PATCH", `/v1/email/accounts/${x.id}`, { ...as(o), body: { label: "Orders", senderName: "Musab Orders" } });
    expect(r.json()).toMatchObject({ label: "Orders", senderName: "Musab Orders" });
    expect((await A.call("PATCH", `/v1/email/accounts/${x.id}`, { ...as(o), body: { senderName: null } })).json().senderName).toBeNull();
    expect((await A.call("PATCH", `/v1/email/accounts/${x.id}`, { ...as(o), body: {} })).statusCode).toBe(400);
    expect((await A.call("PATCH", `/v1/email/accounts/${x.id}`, { ...as(o), body: { secretEnc: "x" } })).statusCode).toBe(400);
  });
});

describe("removing a mailbox", () => {
  const queued = (orgId: string, connectionId: string, over: object = {}) => prisma.emailMessage.create({ data: { orgId, connectionId, provider: "email_smtp", fromAddress: "orders@musab.example", toAddresses: ["b@x.example"], subject: "Hi", bodyHtml: "<p>x</p>", bodyText: "x", ...over } as never });
  it("deletes the mailbox and its saved password, fails what was waiting to go through it, and keeps what was already sent", async () => {
    const o = await A.signup("Musab"), x = (await A.call("POST", "/v1/email/accounts/smtp", { ...as(o), body: smtpBody() })).json();
    const waiting = await queued(o.orgId, x.id), sending = await queued(o.orgId, x.id, { status: "sending" }), sent = await queued(o.orgId, x.id, { status: "accepted", acceptedAt: new Date() });
    expect((await A.call("DELETE", `/v1/email/accounts/${x.id}`, as(o))).statusCode).toBe(204);
    expect(await prisma.connection.count()).toBe(0);
    expect(await prisma.emailMessage.findUniqueOrThrow({ where: { id: waiting.id } })).toMatchObject({ status: "failed", errorCode: "no_account", error: expect.stringMatching(/removed before this was sent/), connectionId: null });
    expect((await prisma.emailMessage.findUniqueOrThrow({ where: { id: sending.id } })).status).toBe("sending");     // already in flight: the worker settles it
    expect(await prisma.emailMessage.findUniqueOrThrow({ where: { id: sent.id } })).toMatchObject({ status: "accepted", connectionId: null });
    expect(await prisma.outbox.count({ where: { topic: "connection.revoke" } })).toBe(0);                          // SMTP has nothing to revoke
    expect(await prisma.auditLog.count({ where: { action: "email.account_removed" } })).toBe(1);
  });
  it("asks Google to forget a Gmail sign-in, handing the worker the saved secret still encrypted", async () => {
    const o = await A.signup("Musab"), id = randomUUID();
    const { encryptSecret } = await import("@exora/db");
    await prisma.connection.create({ data: { id, orgId: o.orgId, provider: "gmail", label: "Gmail", externalId: "a@gmail.example", status: "connected", ownerUserId: o.userId, secretEnc: encryptSecret(KEY, { refreshToken: "RT-secret", email: "a@gmail.example" }, id), meta: { email: "a@gmail.example" }, scopes: [] } as never });
    expect((await A.call("DELETE", `/v1/email/accounts/${id}`, as(o))).statusCode).toBe(204);
    const job = await prisma.outbox.findFirstOrThrow({ where: { topic: "connection.revoke" } });
    expect(job.aggregateId).toBe(id);
    expect(JSON.stringify(job.payload)).not.toContain("RT-secret");
    const p = job.payload as { connectionId: string; provider: string; secretEnc: string };
    expect(decryptSecret(KEY, p.secretEnc, p.connectionId)).toMatchObject({ refreshToken: "RT-secret" });
  });
  it("cancels a sign-in that was never finished, with nothing to revoke", async () => {
    const o = await A.signup("Musab"), s = await startSignIn(o);
    expect((await A.call("DELETE", `/v1/email/accounts/${s.pendingId}`, as(o))).statusCode).toBe(204);
    expect(await prisma.connection.count()).toBe(0);
    expect(await prisma.outbox.count()).toBe(0);
    expect((await callback({ code: s.code, state: s.state })).headers.location).toMatch(/error=/);       // its link is dead too
  });
  it("the older Connections page also asks Google to forget a Gmail sign-in when it disconnects one", async () => {
    const o = await A.signup("Musab"), id = randomUUID();
    const { encryptSecret } = await import("@exora/db");
    await prisma.connection.create({ data: { id, orgId: o.orgId, provider: "gmail", label: "Gmail", externalId: "a@gmail.example", status: "connected", secretEnc: encryptSecret(KEY, { refreshToken: "RT" }, id), meta: {}, scopes: [] } as never });
    expect((await A.call("DELETE", `/v1/connections/${id}`, as(o))).statusCode).toBe(204);
    expect(await prisma.outbox.count({ where: { topic: "connection.revoke" } })).toBe(1);
    expect((await prisma.connection.findUniqueOrThrow({ where: { id } })).secretEnc).toBeNull();
  });
});
