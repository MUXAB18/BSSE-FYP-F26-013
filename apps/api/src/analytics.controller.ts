import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ANALYTICS_DASHBOARDS, ANALYTICS_RULES, METRICS, analyticsRefreshBody, analyticsTimezoneBody, intelligenceQuery, type AnalyticsDashboard } from "@exora/shared";
import { AnalyticsService } from "./analytics.service";
import { Auth, Requires } from "./auth.guard";
import type { Actor } from "./flow-support";

/*
 * Analytics and process intelligence (docs/ANALYTICS.md). Reads need analytics.read; recomputing the rollup and the company time zone need analytics.manage.
 * The company always comes from the caller's membership; from/to are inclusive YYYY-MM-DD days in that company's time zone.
 */
@Controller("v1/analytics")
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private readonly s: AnalyticsService) {}
  /** Every metric with its formula, source, basis and caveat, so a number on a dashboard can always be traced to its definition. */
  @Get("metrics") @Requires("analytics.read") metrics() { return { items: METRICS, dashboards: ANALYTICS_DASHBOARDS, rules: ANALYTICS_RULES }; }
  @Get("status") @Requires("analytics.read") status(@Auth() a: Actor) { return this.s.status(a.orgId); }
  @Get("dashboards/:name") @Requires("analytics.read") dashboard(@Auth() a: Actor, @Param("name") name: string, @Query() query: unknown) {
    return this.s.dashboard(a.orgId, name.slice(0, 40) as AnalyticsDashboard, intelligenceQuery.parse(query ?? {}));
  }
  @Get("insights") @Requires("analytics.read") insights(@Auth() a: Actor, @Query() query: unknown) { return this.s.insights(a.orgId, intelligenceQuery.parse(query ?? {})); }
  @Post("refresh") @Requires("analytics.manage") @HttpCode(200) refresh(@Auth() a: Actor, @Body() b: unknown) { return this.s.refresh(a.orgId, analyticsRefreshBody.parse(b ?? {})); }
  @Put("timezone") @Requires("analytics.manage") timezone(@Auth() a: Actor, @Body() b: unknown) { return this.s.setTimezone(a.orgId, a.userId, analyticsTimezoneBody.parse(b).timezone); }
}
