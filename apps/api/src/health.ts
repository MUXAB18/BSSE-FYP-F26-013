import { Controller, Get, HttpCode, Inject, ServiceUnavailableException } from "@nestjs/common";
import { Auth, Public, Requires, type AuthContext } from "./auth.guard";
import { HealthService } from "./health.service";

@Controller("v1")
export class HealthReportController {
  constructor(@Inject(HealthService) private readonly s: HealthService) {}
  /** For a load balancer or uptime monitor: says only whether the database answers. No detail, no company data, never cached. */
  @Get("health/ready") @Public() @HttpCode(200)
  async ready() { const p = await this.s.ping(); if (!p.ok) throw new ServiceUnavailableException("Not ready"); return { ok: true }; }
  /** The full picture for the caller's company. */
  @Get("ops/health") @Requires("operations.read")
  report(@Auth() a: AuthContext) { return this.s.report(a.orgId!); }
}
