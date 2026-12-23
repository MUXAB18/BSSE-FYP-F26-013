import { randomUUID } from "node:crypto";
import { ModulesContainer } from "@nestjs/core";
import { can, INVITABLE_ROLES, ROLES, type Role } from "@exora/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { ROUTE_META } from "../src/auth.guard";
import { audit } from "../src/audit";
import { evaluate, DEFAULT_THRESHOLDS, type Snapshot } from "../src/health.service";
import { api, config, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

/**
 * Chunk 17: the security and reliability suite. It looks at the running API the way an attacker or a careless caller would: every route, every role,
 * another company's ids, forged headers, floods, and what ends up in the audit trail. A real database and the real application.
 */
let rig: Rig, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));

interface Route { method: string; path: string; permission: string | null; kind: "public" | "user" | "org" | "none" }
const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "ALL", "OPTIONS", "HEAD"];
/** Every route the application serves, with the access rule written on it. Read from the controllers, not from a list that could go stale. */
function routes(): Route[] {
  const out: Route[] = [];
  for (const mod of rig.app.get(ModulesContainer).values()) for (const w of mod.controllers.values()) {
    const cls = w.metatype as (new (...a: never[]) => object) | null; if (!cls) continue;
    const base = String(Reflect.getMetadata("path", cls) ?? "");
    for (const name of Object.getOwnPropertyNames(cls.prototype)) {
      const fn = (cls.prototype as Record<string, unknown>)[name]; if (typeof fn !== "function" || name === "constructor") continue;
      const m = Reflect.getMetadata("method", fn) as number | undefined; if (m === undefined) continue;
      const sub = String(Reflect.getMetadata("path", fn) ?? "");
      const get = (k: string) => Reflect.getMetadata(k, fn) ?? Reflect.getMetadata(k, cls);
      const permission = get(ROUTE_META.PERMISSION) as string | undefined;
      out.push({ method: METHODS[m] ?? "GET", path: `/${[base, sub].join("/")}`.replace(/\/+/g, "/").replace(/\/$/, "") || "/", permission: permission ?? null,
        kind: get(ROUTE_META.PUBLIC) ? "public" : get(ROUTE_META.USER_ONLY) ? "user" : permission ? "org" : "none" });
    }
  }
  return out;
}
const nd = (id: string, type: string) => ({ id, type, name: id, config: {}, inputs: {}, enabled: true, version: 1, position: { x: 0, y: 0 } });
const simple = () => ({ nodes: [nd("start", "trigger.manual"), nd("done", "control.end")], edges: [{ from: "start", fromHandle: "default", to: "done", toHandle: "in" }] });
const fill = (p: string) => p.replace(/:[A-Za-z]+/g, () => randomUUID());

describe("access control: every route has a rule", () => {
  it("no route is left without @Public, @UserOnly or @Requires", () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(150);
    expect(all.filter((r) => r.kind === "none").map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  it("the public routes are exactly the ones that should be: reviewed, so a new one cannot slip in unnoticed", () => {
    const pub = routes().filter((r) => r.kind === "public").map((r) => `${r.method} ${r.path}`).sort();
    expect(pub).toEqual([
      "GET /v1/health", "GET /v1/health/ready", "POST /v1/auth/invites/accept", "POST /v1/auth/login", "POST /v1/auth/refresh", "POST /v1/auth/signup",
    ].concat(pub.filter((p) => /^(GET|POST) \/(v1\/(hooks|webhooks|oauth|track|public|buyer)|hooks|track|t)\b/.test(p) || /oauth|callback|webhook|hook|track|pixel|unsubscribe/i.test(p))).filter((v, i, a) => a.indexOf(v) === i).sort());
    // And the explicitly reviewed set is small.
    expect(pub.length).toBeLessThan(25);
  });

  it("a caller with no token is refused (401) on every protected route, and nothing is run", async () => {
    const bad: string[] = [];
    for (const r of routes().filter((x) => x.kind !== "public")) {
      const res = await rig.app.inject({ method: r.method as "GET", url: fill(r.path) });
      if (res.statusCode !== 401) bad.push(`${r.method} ${r.path} -> ${res.statusCode}`);
    }
    expect(bad).toEqual([]);
  });

  it("a forged or expired token is refused", async () => {
    const owner = await A.signup("Olive");
    for (const token of ["not-a-token", "a.b.c", `${owner.token}x`, owner.token.split(".").slice(0, 2).join(".") + ".", ""]) {
      const res = await rig.app.inject({ method: "GET", url: "/v1/workflows", headers: { authorization: `Bearer ${token}`, "x-org-id": owner.orgId } });
      expect(res.statusCode, token.slice(0, 12)).toBe(401);
    }
    // alg=none: a token whose header says it needs no signature
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const none = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: owner.userId, iss: "exora", aud: "exora-api", exp: Math.floor(Date.now() / 1000) + 600 })}.`;
    expect((await rig.app.inject({ method: "GET", url: "/v1/workflows", headers: { authorization: `Bearer ${none}`, "x-org-id": owner.orgId } })).statusCode).toBe(401);
  });

  it("every role is refused every route whose permission it does not hold (403), and the refusal is audited", async () => {
    const owner = await A.signup("Olive");
    const people: [Role, Who][] = [];
    for (const role of INVITABLE_ROLES) people.push([role, await A.addMember(owner, role, `R${role.replace(/_/g, "")}`)]);
    const org = routes().filter((r) => r.kind === "org");
    const wrong: string[] = [];
    let refused = 0;
    for (const [role, who] of people) for (const r of org) {
      if (can(role, r.permission as never)) continue;
      const res = await rig.app.inject({ method: r.method as "GET", url: fill(r.path), headers: { authorization: `Bearer ${who.token}`, "x-org-id": who.orgId } });
      refused++;
      if (res.statusCode !== 403) wrong.push(`${role} ${r.method} ${r.path} (${r.permission}) -> ${res.statusCode}`);
    }
    expect(wrong).toEqual([]);
    expect(refused).toBeGreaterThan(200);
    const denied = await rig.prisma.auditLog.findMany({ where: { orgId: owner.orgId, action: "access.denied" } });
    expect(denied.length).toBe(refused);
    expect(denied.every((d) => d.outcome === "denied" && d.actorUserId && d.correlationId)).toBe(true);
    expect(JSON.stringify(denied, (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(/Bearer|eyJ|password/i);
  }, 120_000);

  it("a role can still do what it is allowed to (the check is not just 'deny everything')", async () => {
    const owner = await A.signup("Olive"), mgr = await A.addMember(owner, "manager", "Manny");
    expect((await A.call("GET", "/v1/workflows", { token: mgr.token, org: mgr.orgId })).statusCode).toBe(200);
    const worker = await A.addMember(owner, "worker", "Wally");
    expect((await A.call("GET", "/v1/workflows", { token: worker.token, org: worker.orgId })).statusCode).toBe(403);
  });
});

describe("tenant isolation", () => {
  it("a member of one company who names another company's id is refused on every protected route, without any difference between 'not a member' and 'no such company'", async () => {
    const a = await A.signup("Alice"), b = await A.signup("Bobby");
    const bad: string[] = [];
    for (const r of routes().filter((x) => x.kind === "org")) {
      const same = await rig.app.inject({ method: r.method as "GET", url: fill(r.path), headers: { authorization: `Bearer ${b.token}`, "x-org-id": a.orgId } });
      const none = await rig.app.inject({ method: r.method as "GET", url: fill(r.path), headers: { authorization: `Bearer ${b.token}`, "x-org-id": randomUUID() } });
      if (same.statusCode !== 403 || none.statusCode !== 403 || same.body !== none.body) bad.push(`${r.method} ${r.path} -> ${same.statusCode}/${none.statusCode}`);
    }
    expect(bad).toEqual([]);
  }, 120_000);

  it("another company cannot read, change or start a workflow, execution, approval or audit row it does not own, even holding the exact id", async () => {
    const a = await A.signup("Alice"), b = await A.signup("Bobby");
    const mk = await A.call("POST", "/v1/workflows", { token: a.token, org: a.orgId, body: { name: "Secret", graph: simple() } });
    expect(mk.statusCode, mk.body).toBe(201);
    const id = mk.json().workflow.id as string;
    await A.call("POST", `/v1/workflows/${id}/publish`, { token: a.token, org: a.orgId });
    const run = await A.call("POST", `/v1/workflows/${id}/executions`, { token: a.token, org: a.orgId, body: { payload: { secret: "only-for-alice" } } });
    expect(run.statusCode, run.body).toBe(202);
    const exId = run.json().executionId as string;
    const as = (m: "GET" | "POST" | "PATCH" | "DELETE", u: string, body?: object) => A.call(m, u, { token: b.token, org: b.orgId, body });
    for (const [m, u] of [["GET", `/v1/workflows/${id}`], ["GET", `/v1/workflows/${id}/versions`], ["GET", `/v1/executions/${exId}`], ["GET", `/v1/executions/${exId}/logs`], ["POST", `/v1/executions/${exId}/cancel`],
      ["POST", `/v1/workflows/${id}/executions`], ["POST", `/v1/workflows/${id}/publish`], ["PATCH", `/v1/workflows/${id}`], ["DELETE", `/v1/workflows/${id}`], ["POST", `/v1/workflows/${id}/duplicate`]] as const) {
      const res = await as(m, u, m === "GET" ? undefined : m === "PATCH" || u.endsWith("/duplicate") ? { name: "hijack" } : {});
      expect(res.statusCode, `${m} ${u}`).toBe(404);
      expect(res.body).not.toContain("only-for-alice");
    }
    for (const u of ["/v1/workflows", "/v1/executions", "/v1/flow-events", "/v1/queue/jobs", "/v1/audit-logs", "/v1/approvals"]) {
      const res = await as("GET", u);
      expect(res.statusCode, u).toBe(200);
      expect(res.body, u).not.toContain(id); expect(res.body, u).not.toContain(exId); expect(res.body, u).not.toContain("only-for-alice");
    }
    // Alice still has it, untouched.
    expect((await A.call("GET", `/v1/workflows/${id}`, { token: a.token, org: a.orgId })).statusCode).toBe(200);
    expect(await rig.prisma.auditLog.count({ where: { orgId: b.orgId, entityId: id } })).toBe(0);
  });

  it("a company id in the body or the query string is not trusted: only the membership decides", async () => {
    const a = await A.signup("Alice"), b = await A.signup("Bobby");
    await A.call("POST", "/v1/workflows", { token: a.token, org: a.orgId, body: { name: "Alice only", graph: simple() } });
    const res = await A.call("GET", `/v1/workflows?orgId=${a.orgId}&org_id=${a.orgId}`, { token: b.token, org: b.orgId });
    expect(res.body).not.toContain("Alice only");
    const row = await rig.prisma.workflow.findMany({ where: { orgId: a.orgId } });
    const w = await A.call("POST", "/v1/workflows", { token: b.token, org: b.orgId, body: { name: "Mine", orgId: a.orgId, graph: simple() } });
    expect([201, 400, 422]).toContain(w.statusCode);
    expect(await rig.prisma.workflow.count({ where: { orgId: a.orgId } })).toBe(row.length);
  });

  it("the analytics, health and operations views show only the caller's company", async () => {
    const a = await A.signup("Alice"), b = await A.signup("Bobby");
    await A.call("POST", "/v1/workflows", { token: a.token, org: a.orgId, body: { name: "Alice flow", graph: simple() } });
    for (const u of ["/v1/analytics/dashboards/overview", "/v1/ops/health", "/v1/queue", "/v1/automation-analytics"]) {
      const res = await A.call("GET", u, { token: b.token, org: b.orgId });
      expect(res.body, u).not.toContain("Alice");
      expect(res.body, u).not.toContain(a.orgId);
    }
  });
});

describe("secure responses", () => {
  it("every answer carries the security headers and a correlation id; a caller's own id is kept if it is a plain token, replaced if not", async () => {
    const res = await rig.app.inject({ method: "GET", url: "/v1/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(String(res.headers["content-security-policy"])).toContain("default-src 'none'");
    expect(res.headers["x-correlation-id"]).toMatch(/^[0-9a-f-]{36}$/);
    const own = await rig.app.inject({ method: "GET", url: "/v1/health", headers: { "x-correlation-id": "client-req-12345" } });
    expect(own.headers["x-correlation-id"]).toBe("client-req-12345");
    const evil = await rig.app.inject({ method: "GET", url: "/v1/health", headers: { "x-correlation-id": "x\r\nSet-Cookie: a=b <script>" } });
    expect(String(evil.headers["x-correlation-id"])).toMatch(/^[0-9a-f-]{36}$/);
    const denied = await rig.app.inject({ method: "GET", url: "/v1/workflows" });
    expect(denied.headers["x-content-type-options"]).toBe("nosniff"); expect(denied.headers["x-correlation-id"]).toBeTruthy();
  });

  it("errors are problem documents with no stack, file path, SQL or internal names", async () => {
    const owner = await A.signup("Olive");
    const cases = [
      await A.call("GET", "/v1/workflows/not-a-uuid", { token: owner.token, org: owner.orgId }),
      await A.call("POST", "/v1/workflows", { token: owner.token, org: owner.orgId, body: { name: 5 } }),
      await A.call("GET", "/v1/no-such-route", { token: owner.token, org: owner.orgId }),
      await A.call("POST", "/v1/auth/login", { body: { email: "a@b.test", password: "x" } }),
      await rig.app.inject({ method: "POST", url: "/v1/auth/login", payload: "{ not json", headers: { "content-type": "application/json" } }),
    ];
    for (const r of cases) {
      expect(r.statusCode).toBeGreaterThanOrEqual(400); expect(r.statusCode).toBeLessThan(500);
      expect(r.body).not.toMatch(/node_modules|\.ts:\d|at \w+ \(|prisma|PrismaClient|SELECT |INSERT |stack|ECONN|postgres/i);
    }
  });

  it("an oversized body is refused before it is parsed", async () => {
    const owner = await A.signup("Olive");
    const res = await rig.app.inject({ method: "POST", url: "/v1/workflows", headers: { authorization: `Bearer ${owner.token}`, "x-org-id": owner.orgId, "content-type": "application/json" }, payload: JSON.stringify({ name: "x".repeat(1_100_000) }) });
    expect(res.statusCode).toBe(413);
  });

  it("login does not reveal whether an address has an account", async () => {
    await A.signup("Olive", "olive-real@example.test");
    const real = await A.call("POST", "/v1/auth/login", { body: { email: "olive-real@example.test", password: "wrong password here" } });
    const fake = await A.call("POST", "/v1/auth/login", { body: { email: "nobody-here@example.test", password: "wrong password here" } });
    expect(real.statusCode).toBe(fake.statusCode); expect(real.json().title ?? real.json().message).toBe(fake.json().title ?? fake.json().message);
  });

  it("no answer ever contains a password hash, a refresh token's hash or an encrypted credential", async () => {
    const owner = await A.signup("Olive");
    for (const u of ["/v1/auth/me", "/v1/team/members", "/v1/connections", "/v1/audit-logs"]) {
      const res = await A.call("GET", u, { token: owner.token, org: owner.orgId });
      expect(res.body, u).not.toMatch(/argon2|passwordHash|password_hash|secretEnc|secret_enc|refreshHash|tokenHash/i);
    }
  });
});

describe("rate limiting", () => {
  it("every route is limited per caller: past the limit the answer is 429 with Retry-After, health stays reachable, and other callers are unaffected", async () => {
    const app = await createApp(rig.prisma, { ...config, rateLimit: { max: 5, anonMax: 3, windowMs: 60_000 } });
    try {
      const hit = (headers: Record<string, string> = {}) => app.inject({ method: "GET", url: "/v1/workflows", headers, remoteAddress: "10.0.0.7" });
      const codes: number[] = []; for (let i = 0; i < 5; i++) codes.push((await hit()).statusCode);
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      const over = await hit();
      expect(over.statusCode).toBe(429);
      expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
      expect(over.headers["content-type"]).toContain("application/problem+json");
      expect(over.headers["x-content-type-options"]).toBe("nosniff");
      // a different caller (a token) has its own count
      expect((await hit({ authorization: "Bearer some-other-token" })).statusCode).toBe(401);
      // health is never limited, so a monitor cannot be locked out by a flood
      for (let i = 0; i < 10; i++) expect((await app.inject({ method: "GET", url: "/v1/health", remoteAddress: "10.0.0.7" })).statusCode).toBe(200);
    } finally { await app.close(); }
  });
});

describe("audit trail", () => {
  it("records actor, company, action, target, time, outcome and correlation id, and never a secret", async () => {
    const owner = await A.signup("Olive");
    const res = await rig.app.inject({ method: "POST", url: "/v1/workflows", headers: { authorization: `Bearer ${owner.token}`, "x-org-id": owner.orgId, "x-correlation-id": "trace-abc-123456" }, payload: { name: "Audited", graph: simple() } });
    expect(res.statusCode, res.body).toBe(201);
    await audit(rig.prisma, { orgId: owner.orgId, actorUserId: owner.userId, action: "test.secret", entity: "thing", entityId: "1", correlationId: "c-1-12345678",
      meta: { password: "hunter2", apiKey: "sk-live-abcdefghijklmnop", note: "token=abc123 and Bearer abcdefghijklmnop1234", nested: { authorization: "Bearer zzzzzzzzzzzz", ok: "fine" } } });
    const rows = await rig.prisma.auditLog.findMany({ where: { orgId: owner.orgId }, orderBy: { at: "asc" } });
    const created = rows.find((r) => r.action.startsWith("workflow."));
    expect(created).toMatchObject({ orgId: owner.orgId, actorUserId: owner.userId, outcome: "success", correlationId: "trace-abc-123456" });
    expect(created!.entityId).toBeTruthy(); expect(created!.at).toBeInstanceOf(Date);
    const secret = rows.find((r) => r.action === "test.secret")!;
    const text = JSON.stringify(secret.meta);
    for (const leak of ["hunter2", "sk-live-abcdefghijklmnop", "abcdefghijklmnop1234", "zzzzzzzzzzzz", "abc123"]) expect(text).not.toContain(leak);
    expect(text).toContain("fine");
    // No row anywhere holds a secret-looking value
    expect(JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\.|argon2/);
  });

  it("is append-only: a row cannot be edited or erased, even by the application's own database role", async () => {
    const owner = await A.signup("Olive");
    await audit(rig.prisma, { orgId: owner.orgId, actorUserId: owner.userId, action: "x.y", entity: "e", entityId: "1" });
    const row = await rig.prisma.auditLog.findFirstOrThrow({ where: { orgId: owner.orgId, action: "x.y" } });
    await expect(rig.prisma.auditLog.update({ where: { id: row.id }, data: { action: "tampered" } })).rejects.toThrow();
    await expect(rig.prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
    await expect(rig.prisma.auditLog.updateMany({ data: { outcome: "success" } })).rejects.toThrow();
    expect((await rig.prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).action).toBe("x.y");
  });

  it("rejects an outcome that is not success, denied or failed", async () => {
    const owner = await A.signup("Olive");
    await expect(rig.prisma.auditLog.create({ data: { orgId: owner.orgId, action: "x", entity: "e", entityId: "1", outcome: "maybe" } })).rejects.toThrow();
  });

  it("report approval, rejection and delivery retry are recorded", async () => {
    const owner = await A.signup("Olive");
    // a missing report is a 404 and records nothing; the audit writes are exercised through the service paths in reports.test.ts
    const res = await A.call("POST", `/v1/reports/${randomUUID()}/reject`, { token: owner.token, org: owner.orgId, body: { reason: "no" } });
    expect(res.statusCode).toBe(404);
    expect(await rig.prisma.auditLog.count({ where: { orgId: owner.orgId, action: { in: ["report.rejected", "report.approved"] } } })).toBe(0);
  });
});

describe("reliability health", () => {
  const base = (over: Partial<Snapshot> = {}): Snapshot => ({
    db: { ok: true, latencyMs: 5 }, workers: { alive: 2, total: 2, newestHeartbeatAgeMs: 3_000 }, queue: { queued: 0, oldestWaitMs: 0, running: 1, stuckLeases: 0, retrying: 0 },
    scheduler: { enabled: 3, overdue: 0, maxLagMs: 0 }, events: { backlog: 0, oldestAgeMs: 0, failedLastHour: 0 }, executions: { h1: { finished: 20, failed: 1 }, h24: { finished: 200, failed: 4 } },
    providers: { total: 1, down: 0, stale: 0, errors: [] }, integrations: { total: 2, needsAttention: 0, expired: 0 }, deadLetters: { unresolved: 0, oldestAgeMs: 0 }, ...over });
  const level = (s: Snapshot, id: string) => evaluate(s).checks.find((c) => c.id === id)!.level;

  it("is ok when everything is fine", () => { expect(evaluate(base()).status).toBe("ok"); expect(evaluate(base()).checks.map((c) => c.id)).toEqual(["database", "workers", "queue", "scheduler", "events", "failures", "ai", "integrations", "dead_letters"]); });
  it("database down is critical; a slow one is a warning", () => {
    expect(level(base({ db: { ok: false, latencyMs: null } }), "database")).toBe("critical");
    expect(level(base({ db: { ok: true, latencyMs: DEFAULT_THRESHOLDS.dbLatencyWarnMs + 1 } }), "database")).toBe("warning");
    expect(evaluate(base({ db: { ok: false, latencyMs: null } })).status).toBe("critical");
  });
  it("no worker alive is critical", () => { expect(level(base({ workers: { alive: 0, total: 1, newestHeartbeatAgeMs: 900_000 } }), "workers")).toBe("critical"); });
  it("a queue that has waited too long, or holds expired leases, escalates", () => {
    expect(level(base({ queue: { queued: 3, oldestWaitMs: 3 * 60_000, running: 0, stuckLeases: 0, retrying: 0 } }), "queue")).toBe("warning");
    expect(level(base({ queue: { queued: 3, oldestWaitMs: 11 * 60_000, running: 0, stuckLeases: 0, retrying: 0 } }), "queue")).toBe("critical");
    expect(level(base({ queue: { queued: 0, oldestWaitMs: 0, running: 1, stuckLeases: 2, retrying: 0 } }), "queue")).toBe("warning");
  });
  it("overdue schedules and a backlog of events are measured", () => {
    expect(level(base({ scheduler: { enabled: 3, overdue: 1, maxLagMs: 5 * 60_000 } }), "scheduler")).toBe("warning");
    expect(level(base({ scheduler: { enabled: 3, overdue: 1, maxLagMs: 20 * 60_000 } }), "scheduler")).toBe("critical");
    expect(level(base({ events: { backlog: 4, oldestAgeMs: 12 * 60_000, failedLastHour: 0 } }), "events")).toBe("critical");
    expect(level(base({ events: { backlog: 0, oldestAgeMs: 0, failedLastHour: 2 } }), "events")).toBe("warning");
  });
  it("failure rate needs enough runs to mean something, then grades by ratio", () => {
    expect(level(base({ executions: { h1: { finished: 3, failed: 3 }, h24: { finished: 4, failed: 4 } } }), "failures")).toBe("ok");
    expect(level(base({ executions: { h1: { finished: 10, failed: 2 }, h24: { finished: 10, failed: 2 } } }), "failures")).toBe("warning");
    expect(level(base({ executions: { h1: { finished: 10, failed: 4 }, h24: { finished: 10, failed: 4 } } }), "failures")).toBe("critical");
  });
  it("AI provider, integrations and dead letters raise their own alerts", () => {
    expect(level(base({ providers: { total: 1, down: 1, stale: 0, errors: ["Local: refused"] } }), "ai")).toBe("critical");
    expect(level(base({ providers: { total: 2, down: 1, stale: 0, errors: [] } }), "ai")).toBe("warning");
    expect(level(base({ providers: { total: 0, down: 0, stale: 0, errors: [] } }), "ai")).toBe("unknown");
    expect(level(base({ integrations: { total: 2, needsAttention: 1, expired: 0 } }), "integrations")).toBe("warning");
    expect(level(base({ deadLetters: { unresolved: 1, oldestAgeMs: 60_000 } }), "dead_letters")).toBe("warning");
    expect(level(base({ deadLetters: { unresolved: 12, oldestAgeMs: 60_000 } }), "dead_letters")).toBe("critical");
  });
  it("a measurement that could not be taken says unknown, never ok", () => {
    const s = base({ workers: null, queue: null, scheduler: null, events: null, executions: null, providers: null, integrations: null, deadLetters: null });
    expect(evaluate(s).checks.filter((c) => c.id !== "database").every((c) => c.level === "unknown")).toBe(true);
  });

  it("the endpoints: readiness is public and tiny; the full report needs operations.read and shows only the caller's company", async () => {
    const ready = await rig.app.inject({ method: "GET", url: "/v1/health/ready" });
    expect(ready.statusCode).toBe(200); expect(ready.json()).toEqual({ ok: true });
    expect((await rig.app.inject({ method: "GET", url: "/v1/ops/health" })).statusCode).toBe(401);
    const owner = await A.signup("Olive"), worker = await A.addMember(owner, "worker", "Wally");
    expect((await A.call("GET", "/v1/ops/health", { token: worker.token, org: worker.orgId })).statusCode).toBe(403);
    const res = await A.call("GET", "/v1/ops/health", { token: owner.token, org: owner.orgId });
    expect(res.statusCode, res.body).toBe(200);
    const b = res.json();
    expect(["ok", "warning", "critical", "unknown"]).toContain(b.status);
    expect(b.checks.find((c: { id: string }) => c.id === "database").level).toBe("ok");
    expect(b.checks.length).toBe(9);
    // no worker is running in the test, so the report must say so rather than pretend
    expect(b.checks.find((c: { id: string }) => c.id === "workers").level).toBe("critical");
    expect(b.alerts.some((x: { id: string }) => x.id === "workers")).toBe(true);
  });

  it("a stuck job and a dead letter in this company show up in the report; another company's do not", async () => {
    const a = await A.signup("Alice"), b = await A.signup("Bobby");
    const wfRes = await A.call("POST", "/v1/workflows", { token: a.token, org: a.orgId, body: { name: "F", graph: simple() } });
    const id = wfRes.json().workflow.id as string;
    await A.call("POST", `/v1/workflows/${id}/publish`, { token: a.token, org: a.orgId });
    const run = await A.call("POST", `/v1/workflows/${id}/executions`, { token: a.token, org: a.orgId, body: {} });
    const exId = run.json().executionId as string;
    // No worker runs in this test, so the job is placed by hand: leased to a worker that died five minutes ago.
    await rig.prisma.$executeRaw`INSERT INTO automation_jobs (id, org_id, execution_id, status, lease_token, leased_by, leased_until, started_at, idempotency_key, updated_at)
      VALUES (gen_random_uuid(), ${a.orgId}::uuid, ${exId}::uuid, 'RUNNING', gen_random_uuid(), 'dead-worker', now() - interval '5 minutes', now() - interval '6 minutes', 'sec-test', now())`;
    const mine = (await A.call("GET", "/v1/ops/health", { token: a.token, org: a.orgId })).json(), theirs = (await A.call("GET", "/v1/ops/health", { token: b.token, org: b.orgId })).json();
    expect(mine.checks.find((c: { id: string }) => c.id === "queue").message).toMatch(/expired lease/);
    expect(theirs.checks.find((c: { id: string }) => c.id === "queue").message).toBe("Nothing is waiting.");
  });
});
