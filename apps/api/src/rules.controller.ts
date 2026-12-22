import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { rules } from "@exora/domain";
import { RULE_EVENT_TOPICS, RULE_SETS, activateRuleBody, createRuleBody, firingListQuery, newRuleVersionBody, ruleListQuery, testRuleBody, uuid, validateRuleBody } from "@exora/shared";
import { type Who } from "./approvals.service";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { RulesService } from "./rules.service";

const who = (a: AuthContext): Who => ({ orgId: a.orgId!, userId: a.userId, role: a.role });
const applyBody = z.object({ ruleSet: z.enum(RULE_SETS), entityId: uuid }).strict();
const invoiceModeBody = z.object({ mode: z.enum(["auto_draft", "approve_first"]) }).strict();

/** Business rules (docs/RULES.md). Reading and testing need rules.read; writing, switching on and off, and applying need rules.manage. */
@Controller("v1")
export class RulesController {
  constructor(@Inject(RulesService) private readonly s: RulesService) {}
  /** What a rule can look at and do, so the editor can offer exactly that. */
  @Get("rule-sets") @Requires("rules.read") sets() {
    return { items: RULE_SETS.map((k) => ({ name: k, ...rules.RULE_SET_ENTITY[k], facts: rules.FACT_SCHEMAS[k] })), actions: ["raise_event", "request_approval", "create_invoice_draft"], eventTopics: RULE_EVENT_TOPICS, limits: rules.RULE_LIMITS };
  }
  @Post("rules/validate") @Requires("rules.read") @HttpCode(200) validate(@Body() b: unknown) { const p = validateRuleBody.parse(b); return this.s.validate(p.ruleSet, p.definition); }
  @Get("rules") @Requires("rules.read") list(@Auth() a: AuthContext, @Query() q: unknown) { return this.s.list(a.orgId!, ruleListQuery.parse(q ?? {})); }
  @Post("rules") @Requires("rules.manage") create(@Auth() a: AuthContext, @Body() b: unknown) { return this.s.create(who(a), createRuleBody.parse(b)); }
  @Post("rules/apply") @Requires("rules.manage") @HttpCode(200) apply(@Auth() a: AuthContext, @Body() b: unknown) { const p = applyBody.parse(b); return this.s.evaluateEntity(a.orgId!, p.ruleSet, p.entityId); }
  @Get("rules/:id") @Requires("rules.read") get(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.get(a.orgId!, uuid.parse(id)); }
  @Post("rules/:id/versions") @Requires("rules.manage") addVersion(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.addVersion(who(a), uuid.parse(id), newRuleVersionBody.parse(b)); }
  @Post("rules/:id/activate") @Requires("rules.manage") @HttpCode(200) activate(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.activate(who(a), uuid.parse(id), activateRuleBody.parse(b ?? {}).versionNo); }
  @Post("rules/:id/deactivate") @Requires("rules.manage") @HttpCode(200) deactivate(@Auth() a: AuthContext, @Param("id") id: string) { return this.s.deactivate(who(a), uuid.parse(id)); }
  @Post("rules/:id/test") @Requires("rules.read") @HttpCode(200) test(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { const p = testRuleBody.parse(b); return this.s.test(a.orgId!, uuid.parse(id), p.entityId, p.versionNo); }
  @Get("rules/:id/firings") @Requires("rules.read") firings(@Auth() a: AuthContext, @Param("id") id: string, @Query() q: unknown) { return this.s.firings(a.orgId!, uuid.parse(id), firingListQuery.parse(q ?? {})); }
  @Put("customers/:id/invoice-mode") @Requires("customers.manage") setMode(@Auth() a: AuthContext, @Param("id") id: string, @Body() b: unknown) { return this.s.setInvoiceMode(who(a), uuid.parse(id), invoiceModeBody.parse(b).mode); }
}
