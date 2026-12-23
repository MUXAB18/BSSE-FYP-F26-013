import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { predictBody, publishUpdateBody, requestReviewBody, uuid } from "@exora/shared";
import { type Who } from "./approvals.service";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { DeliveryPromiseService } from "./delivery-promise.service";

const who = (a: AuthContext): Who => ({ orgId: a.orgId!, userId: a.userId, role: a.role });
const limit = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }).strict();

/**
 * Delivery Promise Engine (docs/DELIVERY_PROMISE_ENGINE.md section 10). Reading and predicting need orders.read (and the service also needs
 * vendors.read, because vendor capacity is an input). Asking staff to review needs approvals.request. Releasing the buyer update needs
 * reports.approve, and still refuses unless the approval is approved. The engine runs inside this request for a manual prediction; the automated path runs it in the flow worker.
 */
@Controller("v1")
export class DeliveryPromiseController {
  constructor(@Inject(DeliveryPromiseService) private readonly s: DeliveryPromiseService) {}
  @Get("orders/:orderId/delivery-predictions") @Requires("orders.read") list(@Auth() a: AuthContext, @Param("orderId") id: string, @Query() q: unknown) { return this.s.list(who(a), uuid.parse(id), limit.parse(q ?? {}).limit); }
  @Post("orders/:orderId/delivery-predictions") @Requires("orders.read") @HttpCode(201) predict(@Auth() a: AuthContext, @Param("orderId") id: string, @Body() b: unknown) {
    const p = predictBody.parse(b ?? {});
    return this.s.predict(who(a), uuid.parse(id), { trigger: p.trigger, eventId: p.eventId, samples: p.samples });
  }
  @Get("delivery-predictions/:id") @Requires("orders.read") get(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.get(who(a), uuid.parse(id)); }
  @Post("delivery-predictions/review") @Requires("approvals.request") @HttpCode(201) review(@Auth() a: AuthContext, @Body() b: unknown) {
    const p = requestReviewBody.parse(b ?? {});
    return this.s.requestReview(who(a), p.predictionId, { expiresInHours: p.expiresInHours, source: "user" });
  }
  @Post("delivery-predictions/publish") @Requires("reports.approve") @HttpCode(200) publish(@Auth() a: AuthContext, @Body() b: unknown) { return this.s.publishUpdate(who(a), publishUpdateBody.parse(b ?? {}).approvalId); }
}
