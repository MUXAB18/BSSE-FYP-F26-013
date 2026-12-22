import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { tenantClient, type PrismaClient } from "@exora/db";
import { templateVariables } from "@exora/domain";
import { accountIssue, actionSchema, can, RULE_EVENTS, ruleDto, TEMPLATE_VARIABLES, type Action, type EmailIssue, type RuleBody, type RuleDto, type RuleEvent } from "@exora/shared";
import { z } from "zod";
import { audit } from "../audit";
import { PRISMA } from "../tokens";
import { EmailAccountsService, type Actor } from "./accounts.service";

type EmailAction = Extract<Action, { type: "send_email" }>;
const labelOf = (n: string) => TEMPLATE_VARIABLES.find((v) => v.name === n)?.label ?? n;
const OWN = z.array(actionSchema).length(1);

/**
 * The "when this happens, send that email" screen, for ordinary users. A rule is a classic automation with one `send_email` step, made
 * through the same table so the engine, history and audit are all shared; this class only offers the plain choices (an event, a template,
 * an account, who it goes to) and refuses combinations that could not work, with the reason in plain words, when the rule is saved rather
 * than the first time it runs.
 */
@Injectable()
export class EmailRulesService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(EmailAccountsService) private readonly accounts: EmailAccountsService) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }
  private manager(a: Actor) { return can(a.role, "email.manage"); }

  events(): RuleEvent[] { return RULE_EVENTS; }

  /** Checks one email step against the company's data. Used here and when an administrator saves a classic automation that has an email step. */
  async checkAction(orgId: string, createdBy: string, event: string, act: EmailAction) {
    const ev = RULE_EVENTS.find((e) => e.topic === event);
    if (!ev || !ev.available) throw new BadRequestException("That event is not available yet.");
    if (act.to === "customer" && !ev.toCustomer) throw new BadRequestException(`"${ev.label}" does not know the customer's email address. Choose an address to send it to instead.`);
    const db = this.db(orgId);
    const t = await db.emailTemplate.findUnique({ where: { id: act.templateId } });
    if (!t) throw new NotFoundException("We could not find that template.");
    const needs = templateVariables(t.subject, t.bodyHtml, t.bodyText).used, has = new Set(ev.variables);
    const lacking = needs.filter((n) => !has.has(n));
    if (lacking.length) throw new BadRequestException({ message: `"${t.name}" uses ${lacking.map(labelOf).join(", ")}, which "${ev.label}" cannot fill in. Choose a different template, or edit this one.`, errors: lacking });
    const acct = await this.accounts.resolveForSend({ orgId, userId: createdBy }, act.accountId);   // yours or the company's, and working
    return { template: t, account: acct };
  }

  private async toDto(r: { id: string; name: string; enabled: boolean; trigger: unknown; actions: unknown; createdAt: Date }, lookups: { templates: Map<string, string>; accounts: Map<string, { label: string; provider: string; status: string; lastError: string | null }>; runs: Map<string, { status: string; startedAt: Date; error: string | null }> }): Promise<RuleDto | null> {
    const parsed = OWN.safeParse(r.actions);
    const act = parsed.success ? parsed.data[0] : undefined;
    if (!act || act.type !== "send_email") return null;
    const event = (r.trigger as { event?: string }).event ?? "", ev = RULE_EVENTS.find((e) => e.topic === event);
    const acct = lookups.accounts.get(act.accountId), tpl = lookups.templates.get(act.templateId), run = lookups.runs.get(r.id);
    let issue: EmailIssue | null = null;
    if (!tpl) issue = { message: "The template this rule uses was deleted. Choose another template.", action: "edit", actionLabel: "Choose a template" };
    else if (!acct) issue = { message: "The email account this rule uses was removed. Choose another account.", action: "connect", actionLabel: "Choose an account" };
    else issue = accountIssue({ provider: acct.provider, status: acct.status, phase: "ready", raw: acct.lastError });
    return ruleDto.parse({ id: r.id, name: r.name, enabled: r.enabled, event, eventLabel: ev?.label ?? event, templateId: act.templateId, templateName: tpl ?? null, accountId: act.accountId, accountLabel: acct?.label ?? null, to: act.to, issue,
      lastRun: run ? { status: run.status, at: run.startedAt.toISOString(), note: run.status === "failed" ? "The last email did not go out. Open Email activity to see why." : null } : null, createdAt: r.createdAt.toISOString() });
  }

  private async lookups(a: Actor, rows: { id: string; actions: unknown }[]) {
    const db = this.db(a.orgId), acts = rows.flatMap((r) => { const p = OWN.safeParse(r.actions); return p.success && p.data[0]!.type === "send_email" ? [p.data[0] as EmailAction] : []; });
    const [templates, accounts, runs] = await Promise.all([
      db.emailTemplate.findMany({ where: { id: { in: acts.map((x) => x.templateId) } }, select: { id: true, name: true } }),
      db.connection.findMany({ where: { id: { in: acts.map((x) => x.accountId) }, status: { not: "disconnected" } }, select: { id: true, label: true, provider: true, status: true, lastError: true } }),
      db.automationRun.findMany({ where: { automationId: { in: rows.map((r) => r.id) } }, orderBy: { startedAt: "desc" }, take: 500 }),
    ]);
    const latest = new Map<string, { status: string; startedAt: Date; error: string | null }>();
    for (const r of runs) if (!latest.has(r.automationId)) latest.set(r.automationId, r);
    return { templates: new Map(templates.map((t) => [t.id, t.name])), accounts: new Map(accounts.map((c) => [c.id, c])), runs: latest };
  }

  /** Your rules, or everyone's for the administrator. Rules written with other kinds of step are the automation console's, and not listed here. */
  async list(a: Actor): Promise<RuleDto[]> {
    const rows = await this.db(a.orgId).automation.findMany({ where: { actions: { path: ["0", "type"], equals: "send_email" }, ...(this.manager(a) ? {} : { createdBy: a.userId }) }, orderBy: { createdAt: "asc" }, take: 200 });
    const l = await this.lookups(a, rows);
    return (await Promise.all(rows.map((r) => this.toDto(r, l)))).filter((x): x is RuleDto => !!x);
  }
  private async mine(a: Actor, id: string) {
    const r = await this.db(a.orgId).automation.findUnique({ where: { id } });
    if (!r || !OWN.safeParse(r.actions).success || (r.actions as { type?: string }[])[0]?.type !== "send_email" || (!this.manager(a) && r.createdBy !== a.userId)) throw new NotFoundException("We could not find that rule.");
    return r;
  }
  private async one(a: Actor, id: string) { const r = await this.mine(a, id); return (await this.toDto(r, await this.lookups(a, [r])))!; }

  async create(a: Actor, b: RuleBody): Promise<RuleDto> {
    const act: EmailAction = { type: "send_email", accountId: b.accountId, templateId: b.templateId, to: b.to };
    await this.checkAction(a.orgId, a.userId, b.event, act);
    const id = await this.db(a.orgId).$transaction(async (tx) => {
      const r = await tx.automation.create({ data: { name: b.name, enabled: b.enabled, trigger: { event: b.event, conditions: [] }, actions: [act], createdBy: a.userId } as never });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.rule_created", entity: "automation", entityId: r.id, meta: { event: b.event }, ip: a.ip, userAgent: a.userAgent });
      return r.id;
    });
    return this.one(a, id);
  }
  async update(a: Actor, id: string, b: RuleBody): Promise<RuleDto> {
    const cur = await this.mine(a, id);
    const act: EmailAction = { type: "send_email", accountId: b.accountId, templateId: b.templateId, to: b.to };
    await this.checkAction(a.orgId, cur.createdBy ?? a.userId, b.event, act);
    await this.db(a.orgId).automation.updateMany({ where: { id }, data: { name: b.name, enabled: b.enabled, trigger: { event: b.event, conditions: [] }, actions: [act] } as never });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "email.rule_updated", entity: "automation", entityId: id, meta: { event: b.event }, ip: a.ip, userAgent: a.userAgent });
    return this.one(a, id);
  }
  async setEnabled(a: Actor, id: string, enabled: boolean): Promise<RuleDto> {
    const cur = await this.mine(a, id);
    if (enabled) {                                  // turning it on checks it again: its template or account may have changed since it was made
      const act = (cur.actions as EmailAction[])[0]!;
      await this.checkAction(a.orgId, cur.createdBy ?? a.userId, (cur.trigger as { event: string }).event, act);
    }
    await this.db(a.orgId).automation.updateMany({ where: { id }, data: { enabled } });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: enabled ? "email.rule_enabled" : "email.rule_disabled", entity: "automation", entityId: id, ip: a.ip, userAgent: a.userAgent });
    return this.one(a, id);
  }
  async remove(a: Actor, id: string) {
    await this.mine(a, id);
    await this.db(a.orgId).automation.deleteMany({ where: { id } });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "email.rule_deleted", entity: "automation", entityId: id, ip: a.ip, userAgent: a.userAgent });
  }
}
