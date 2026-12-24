import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { listQuery, syncPushBody, uuid } from "@exora/shared";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { MobileService } from "./mobile.service";
import { MobileViewsService } from "./mobile-views.service";

type Org = AuthContext & { orgId: string; role: NonNullable<AuthContext["role"]> };

/** The mobile app (F-WRK-01..08 and the exporter and client views). Every route names its permission; the client routes also need a customer link. */
@Controller("v1")
export class MobileController {
  constructor(@Inject(MobileService) private readonly s: MobileService, @Inject(MobileViewsService) private readonly v: MobileViewsService) {}

  @Get("mobile/sync/pull") @Requires("progress.record") pull(@Auth() a: Org) { return this.s.pull(a); }
  @Post("mobile/sync/push") @Requires("progress.record") @HttpCode(200) push(@Auth() a: Org, @Body() b: unknown) { const x = syncPushBody.parse(b); return this.s.push(a, x.deviceId, x.commands); }
  @Get("lots/by-qr/:token") @Requires("progress.record") byQr(@Auth() a: Org, @Param("token") token: string) { return this.s.byQr(a, token.slice(0, 100)); }

  @Get("issues") @Requires("progress.record") issues(@Auth() a: Org, @Query() q: unknown) { return this.s.issues(a, listQuery.parse(q ?? {}).status); }
  @Post("issues/:id/resolve") @Requires("orders.write") @HttpCode(200) resolve(@Auth() a: Org, @Param("id") id: string) { return this.s.resolveIssue(a, uuid.parse(id)); }
  @Get("notifications") @Requires("notifications.read") notifications(@Auth() a: Org) { return this.s.notifications(a); }
  @Post("notifications/read") @Requires("notifications.read") @HttpCode(200) read(@Auth() a: Org) { return this.s.markRead(a); }

  @Get("mobile/dashboard") @Requires("orders.read") dashboard(@Auth() a: Org) { return this.v.dashboard(a); }
  @Get("mobile/orders") @Requires("orders.read") orders(@Auth() a: Org, @Query() q: unknown) { return this.v.orders(a, listQuery.parse(q ?? {}).status); }
  @Get("mobile/orders/:id") @Requires("orders.read") order(@Auth() a: Org, @Param("id") id: string) { return this.v.order(a, uuid.parse(id)); }

  @Get("buyer/orders") @Requires("buyer.read") buyerOrders(@Auth() a: Org) { return this.v.buyerOrders(a); }
  @Get("buyer/orders/:id") @Requires("buyer.read") buyerOrder(@Auth() a: Org, @Param("id") id: string) { return this.v.buyerOrder(a, uuid.parse(id)); }
}
