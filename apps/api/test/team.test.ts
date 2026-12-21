import type { PrismaClient } from "@exora/db";
import { canAssignRole, canManageMember, can, ROLES, ROLE_PERMISSIONS, PERMISSIONS } from "@exora/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, PASSWORD, reset, startRig, stopRig, type Rig } from "./helpers";
import { sha256 } from "../src/security";

let rig: Rig, prisma: PrismaClient, A: ReturnType<typeof api>;
beforeAll(async () => { rig = await startRig(); prisma = rig.prisma; A = api(rig); });
afterAll(() => stopRig(rig));
beforeEach(() => reset(rig));
const as = (w: { token: string; orgId: string }) => ({ token: w.token, org: w.orgId });

describe("invites (F-TEN-03)", () => {
  it("an owner invites, the invitee joins with a password, and only a hash of the token is stored", async () => {
    const owner = await A.signup("Musab");
    const inv = (await A.call("POST", "/v1/team/invites", { ...as(owner), body: { email: "Usman@Example.test", role: "manager" } })).json();
    expect(inv.acceptUrl).toBe(`https://web.test/accept-invite?token=${inv.token}`);
    expect(await prisma.invite.count({ where: { tokenHash: inv.token } })).toBe(0);
    expect(await prisma.invite.count({ where: { tokenHash: sha256(inv.token) } })).toBe(1);
    const acc = await A.call("POST", "/v1/auth/invites/accept", { body: { token: inv.token, name: "Usman", password: PASSWORD } });
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({ orgId: owner.orgId, role: "manager" });
    const me = await A.call("GET", "/v1/auth/me", { token: acc.json().tokens.accessToken });
    expect(me.json().user.email).toBe("usman@example.test");
    expect((await A.call("GET", "/v1/team/members", as(owner))).json().map((m: { role: string }) => m.role).sort()).toEqual(["manager", "owner"]);
  });
  it("an invite works once, expires, and can be revoked", async () => {
    const owner = await A.signup("Musab");
    const make = async (email: string) => (await A.call("POST", "/v1/team/invites", { ...as(owner), body: { email, role: "worker" } })).json();
    const one = await make("one@example.test");
    expect((await A.call("POST", "/v1/auth/invites/accept", { body: { token: one.token, name: "One", password: PASSWORD } })).statusCode).toBe(200);
    expect((await A.call("POST", "/v1/auth/invites/accept", { body: { token: one.token, name: "One", password: PASSWORD } })).statusCode).toBe(400);
    const old = await make("old@example.test");
    await prisma.invite.update({ where: { id: old.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await A.call("POST", "/v1/auth/invites/accept", { body: { token: old.token, name: "Old", password: PASSWORD } })).statusCode).toBe(400);
    const gone = await make("gone@example.test");
    expect((await A.call("DELETE", `/v1/team/invites/${gone.id}`, as(owner))).statusCode).toBe(204);
    expect((await A.call("POST", "/v1/auth/invites/accept", { body: { token: gone.token, name: "Gone", password: PASSWORD } })).statusCode).toBe(400);
  });
  it("a second invite to the same address replaces the first", async () => {
    const owner = await A.signup("Musab");
    const a = (await A.call("POST", "/v1/team/invites", { ...as(owner), body: { email: "x@example.test", role: "worker" } })).json();
    const b = (await A.call("POST", "/v1/team/invites", { ...as(owner), body: { email: "x@example.test", role: "supervisor" } })).json();
    expect((await A.call("POST", "/v1/auth/invites/accept", { body: { token: a.token, name: "X", password: PASSWORD } })).statusCode).toBe(400);
    expect((await A.call("POST", "/v1/auth/invites/accept", { body: { token: b.token, name: "X", password: PASSWORD } })).json().role).toBe("supervisor");
  });
  it("an existing account must be signed in as that person to accept", async () => {
    const owner = await A.signup("Musab"), other = await A.signup("Usman");
    const inv = (await A.call("POST", "/v1/team/invites", { ...as(owner), body: { email: other.email, role: "supervisor" } })).json();
    const body = { token: inv.token };
    expect((await A.call("POST", "/v1/auth/invites/accept", { body })).statusCode).toBe(401);
    const stranger = await A.signup("Stranger");
    expect((await A.call("POST", "/v1/auth/invites/accept", { token: stranger.token, body })).statusCode).toBe(401);
    expect((await A.call("POST", "/v1/auth/invites/accept", { token: other.token, body })).statusCode).toBe(200);
    expect((await A.call("GET", "/v1/auth/me", { token: other.token })).json().memberships).toHaveLength(2);
  });
  it("cannot invite an owner, a platform admin, or someone already in the team", async () => {
    const owner = await A.signup("Musab");
    for (const role of ["owner", "platform_admin"]) expect((await A.call("POST", "/v1/team/invites", { ...as(owner), body: { email: "a@example.test", role } })).statusCode).toBe(403);
    expect((await A.call("POST", "/v1/team/invites", { ...as(owner), body: { email: owner.email, role: "worker" } })).statusCode).toBe(409);
  });
});

describe("roles and permissions (F-IAM-01)", () => {
  it("a worker cannot reach manager routes, and a manager cannot touch an owner", async () => {
    const owner = await A.signup("Musab"), mgr = await A.addMember(owner, "manager", "Usman"), worker = await A.addMember(owner, "worker", "Bilal");
    for (const [method, url] of [["GET", "/v1/reports"], ["GET", "/v1/deliveries"], ["GET", "/v1/team/members"]] as const)
      expect((await A.call(method, url, as(worker))).statusCode, url).toBe(403);
    expect((await A.call("GET", "/v1/reports", as(mgr))).statusCode).toBe(200);
    const ownerRow = await prisma.membership.findFirstOrThrow({ where: { userId: owner.userId } });
    expect((await A.call("PATCH", `/v1/team/members/${ownerRow.id}`, { ...as(mgr), body: { role: "worker" } })).statusCode).toBe(403);
    expect((await A.call("DELETE", `/v1/team/members/${ownerRow.id}`, as(mgr))).statusCode).toBe(403);
    expect((await A.call("POST", "/v1/team/invites", { ...as(mgr), body: { email: "o@example.test", role: "owner" } })).statusCode).toBe(403);
  });
  it("a worker cannot invite anyone", async () => {
    const owner = await A.signup("Musab"), worker = await A.addMember(owner, "worker", "Bilal");
    expect((await A.call("POST", "/v1/team/invites", { ...as(worker), body: { email: "x@example.test", role: "worker" } })).statusCode).toBe(403);
  });
  it("changes a role, suspends a member, and a suspended member is locked out at once", async () => {
    const owner = await A.signup("Musab"), sup = await A.addMember(owner, "supervisor", "Hina");
    const row = await prisma.membership.findFirstOrThrow({ where: { userId: sup.userId } });
    expect((await A.call("PATCH", `/v1/team/members/${row.id}`, { ...as(owner), body: { role: "manager" } })).json().role).toBe("manager");
    expect((await A.call("GET", "/v1/reports", as(sup))).statusCode).toBe(200);
    expect((await A.call("DELETE", `/v1/team/members/${row.id}`, as(owner))).statusCode).toBe(204);
    expect((await A.call("GET", "/v1/reports", as(sup))).statusCode).toBe(403);
    expect((await prisma.auditLog.findMany({ where: { action: { startsWith: "member." } } })).map((a) => a.action).sort()).toEqual(["member.role_changed", "member.suspended"]);
  });
  it("nobody can change their own membership, and the last owner stays", async () => {
    const owner = await A.signup("Musab");
    const row = await prisma.membership.findFirstOrThrow({ where: { userId: owner.userId } });
    expect((await A.call("PATCH", `/v1/team/members/${row.id}`, { ...as(owner), body: { role: "worker" } })).statusCode).toBe(400);
    expect((await A.call("DELETE", `/v1/team/members/${row.id}`, as(owner))).statusCode).toBe(400);
  });
  it("members of one organisation cannot see or change another's", async () => {
    const a = await A.signup("Musab"), b = await A.signup("Usman");
    const inv = (await A.call("POST", "/v1/team/invites", { ...as(a), body: { email: "z@example.test", role: "worker" } })).json();
    const rowA = await prisma.membership.findFirstOrThrow({ where: { userId: a.userId } });
    expect((await A.call("GET", "/v1/team/invites", as(b))).json()).toEqual([]);
    expect((await A.call("DELETE", `/v1/team/invites/${inv.id}`, as(b))).statusCode).toBe(404);
    expect((await A.call("PATCH", `/v1/team/members/${rowA.id}`, { ...as(b), body: { role: "worker" } })).statusCode).toBe(404);
    expect((await A.call("GET", "/v1/team/members", as(b))).json()).toHaveLength(1);
  });
});

describe("the permission map", () => {
  it("gives every role an entry and never lets a lower role outrank the owner", () => {
    for (const r of ROLES) expect(ROLE_PERMISSIONS[r]).toBeDefined();
    for (const r of ROLES) for (const p of ROLE_PERMISSIONS[r]) if (r !== "platform_admin" && r !== "buyer_admin" && r !== "buyer_viewer" && r !== "vendor_admin") expect(can("owner", p)).toBe(true);
    expect(PERMISSIONS.every((p) => can("owner", p))).toBe(true);
    expect(can("manager", "org.settings")).toBe(false);
    expect(can("worker", "reports.approve")).toBe(false);
  });
  it("matches the role-assignment rules", () => {
    expect(canAssignRole("manager", "owner")).toBe(false);
    expect(canAssignRole("manager", "worker")).toBe(true);
    expect(canAssignRole("worker", "worker")).toBe(false);
    expect(canAssignRole("vendor_admin", "buyer_admin")).toBe(false);
    expect(canManageMember("manager", "owner")).toBe(false);
    expect(canManageMember("owner", "owner")).toBe(true);
  });
});
