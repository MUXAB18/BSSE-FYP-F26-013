import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startRig, stopRig, type Rig } from "./helpers";

let rig: Rig;
beforeAll(async () => { rig = await startRig(); });
afterAll(() => stopRig(rig));

/** Deny by default: every route must carry an access rule, so a new route cannot ship open by accident. */
describe("route access rules", () => {
  it("every route is @Public, @UserOnly or @Requires(permission)", async () => {
    const { ROUTE_META } = await import("../src/auth.guard");
    const { AuthController, AutomationsController, ConnectionsController, HealthController, HooksController, ReportsController, TeamController } = await import("../src/controllers");
    let n = 0;
    for (const C of [AuthController, AutomationsController, ConnectionsController, HealthController, HooksController, ReportsController, TeamController]) {
      for (const name of Object.getOwnPropertyNames(C.prototype).filter((k) => k !== "constructor")) {
        const h = (C.prototype as unknown as Record<string, object>)[name];
        const has = [ROUTE_META.PUBLIC, ROUTE_META.USER_ONLY, ROUTE_META.PERMISSION].some((k) => Reflect.getMetadata(k, h) !== undefined || Reflect.getMetadata(k, C) !== undefined);
        expect(has, `${C.name}.${name} has no access rule`).toBe(true);
        n++;
      }
    }
    expect(n).toBeGreaterThan(30);
  });
  it("a route with no rule is refused even for a signed-in user", async () => {
    const { AuthGuard } = await import("../src/auth.guard");
    const { Reflector } = await import("@nestjs/core");
    const { signAccess } = await import("../src/security");
    const { config } = await import("./helpers");
    const u = await rig.prisma.user.create({ data: { name: "T", email: "t@example.test" } });
    const sess = await rig.prisma.session.create({ data: { userId: u.id } });
    const token = await signAccess(config.jwtSecret, { userId: u.id, sessionId: sess.id });
    class Bare { handler() {} }
    const guard = new AuthGuard(new Reflector(), rig.prisma, config);
    const ctx = { getHandler: () => Bare.prototype.handler, getClass: () => Bare, switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }) }) };
    await expect(guard.canActivate(ctx as never)).rejects.toThrow(/no access rule/);
    await rig.prisma.session.delete({ where: { id: sess.id } }); await rig.prisma.user.delete({ where: { id: u.id } });
  });
});
