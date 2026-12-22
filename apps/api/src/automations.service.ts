import { BadRequestException, HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { tenantClient, type PrismaClient } from "@exora/db";
import { renderTemplate, validateAutomation, type Ctx } from "@exora/domain";
import { automationDto, EVENT_CATALOG, TOPICS, type AutomationBody, type AutomationDto, type Provider, type RunDto } from "@exora/shared";
import { audit } from "./audit";
import { EmailRulesService } from "./email/rules.service";
import type { AuthContext } from "./auth.guard";
import { randomToken, RateLimiter, sha256 } from "./security";
import { CONFIG, PRISMA, type ApiConfig } from "./tokens";

type Actor = AuthContext & { orgId: string };
type Row = { id: string; name: string; enabled: boolean; trigger: unknown; actions: unknown; createdAt: Date };

@Injectable()
export class AutomationsService {
  private readonly hookLimit = new RateLimiter(60, 60_000);   // per hook URL
  private readonly ipLimit = new RateLimiter(300, 60_000);     // per caller address
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(CONFIG) private readonly config: ApiConfig, @Inject(EmailRulesService) private readonly emailRules: EmailRulesService) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }
  private hookUrl(token: string) { return `${this.config.apiBaseUrl ?? "http://localhost:4000"}/v1/hooks/${token}`; }

  private dto(r: Row, hookToken?: string): AutomationDto {
    return automationDto.parse({ id: r.id, name: r.name, enabled: r.enabled, trigger: r.trigger, actions: r.actions, createdAt: r.createdAt.toISOString(), hookUrl: hookToken ? this.hookUrl(hookToken) : null });
  }
  async list(orgId: string) { return (await this.db(orgId).automation.findMany({ orderBy: { createdAt: "asc" } })).map((r) => this.dto(r)); }

  private async check(orgId: string, body: AutomationBody, userId: string) {
    const conns = await this.db(orgId).connection.findMany({ where: { status: { not: "disconnected" } } });
    const errors = validateAutomation(body, new Map(conns.map((c) => [c.id, c.provider as Provider])));
    if (errors.length) throw new UnprocessableEntityException({ message: "This automation has problems", errors });
    // An email step names a template and an email account: they must exist, work with this event, and be usable by whoever owns the automation.
    for (const [i, act] of body.actions.entries()) if (act.type === "send_email") {
      try { await this.emailRules.checkAction(orgId, userId, body.trigger.event, act); }
      catch (e) { throw new UnprocessableEntityException({ message: "This automation has problems", errors: [`Step ${i + 1}: ${(e as Error).message}`] }); }
    }
  }

  async create(a: Actor, body: AutomationBody) {
    await this.check(a.orgId, body, a.userId);
    const wantsHook = body.trigger.event === TOPICS.webhookReceived;
    const token = wantsHook ? randomToken() : undefined;
    const row = await this.db(a.orgId).$transaction(async (tx) => {
      const r = await tx.automation.create({ data: { name: body.name, enabled: body.enabled, trigger: body.trigger, actions: body.actions, createdBy: a.userId, hookTokenHash: token ? sha256(token) : null } as never });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "automation.created", entity: "automation", entityId: r.id, meta: { event: body.trigger.event, steps: body.actions.length }, ip: a.ip, userAgent: a.userAgent });
      return r;
    });
    return this.dto(row, token);
  }
  async update(a: Actor, id: string, body: AutomationBody) {
    const cur = await this.db(a.orgId).automation.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException("Automation not found");
    await this.check(a.orgId, body, cur.createdBy ?? a.userId);
    if (body.trigger.event === TOPICS.webhookReceived && !cur.hookTokenHash) throw new BadRequestException("Create a new automation to get a hook URL");
    await this.db(a.orgId).automation.updateMany({ where: { id }, data: { name: body.name, enabled: body.enabled, trigger: body.trigger, actions: body.actions } as never });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "automation.updated", entity: "automation", entityId: id, ip: a.ip, userAgent: a.userAgent });
    return this.dto((await this.db(a.orgId).automation.findUnique({ where: { id } }))!);
  }
  async setEnabled(a: Actor, id: string, enabled: boolean) {
    const r = await this.db(a.orgId).automation.updateMany({ where: { id }, data: { enabled } });
    if (!r.count) throw new NotFoundException("Automation not found");
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: enabled ? "automation.enabled" : "automation.disabled", entity: "automation", entityId: id, ip: a.ip, userAgent: a.userAgent });
  }
  async remove(a: Actor, id: string) {
    const r = await this.db(a.orgId).automation.deleteMany({ where: { id } });
    if (!r.count) throw new NotFoundException("Automation not found");
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "automation.deleted", entity: "automation", entityId: id, ip: a.ip, userAgent: a.userAgent });
  }
  async rotateHook(a: Actor, id: string) {
    const cur = await this.db(a.orgId).automation.findUnique({ where: { id } });
    if (!cur || !cur.hookTokenHash) throw new NotFoundException("This automation has no hook URL");
    const token = randomToken();
    await this.db(a.orgId).automation.updateMany({ where: { id }, data: { hookTokenHash: sha256(token) } });
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "automation.hook_rotated", entity: "automation", entityId: id, ip: a.ip, userAgent: a.userAgent });
    return { hookUrl: this.hookUrl(token) };
  }

  async runs(orgId: string, id: string): Promise<RunDto[]> {
    const rows = await this.db(orgId).automationRun.findMany({ where: { automationId: id }, orderBy: { startedAt: "desc" }, take: 50 });
    return rows.map((r) => ({ id: r.id, automationId: r.automationId, topic: r.topic, status: r.status as RunDto["status"], steps: r.steps as RunDto["steps"], error: r.error, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null }));
  }

  /** Shows what each message would say with stand-in values. Nothing is sent and nothing outside is called. */
  async preview(orgId: string, body: AutomationBody, userId: string) {
    await this.check(orgId, body, userId);
    const ev = EVENT_CATALOG.find((e) => e.topic === body.trigger.event)!;
    const ctx: Ctx = {};
    for (const f of ev.fields.filter((f) => !f.endsWith("*"))) { const parts = f.split("."); let cur = ctx; parts.forEach((p, i) => { if (i === parts.length - 1) cur[p] = `[${f}]`; else cur = (cur[p] ??= {}) as Ctx; }); }
    ctx.data = { example: "[data.example]" };
    return body.actions.map((a, i) => {
      try {
        if (a.type === "send_email") return { step: i + 1, type: a.type, text: "Puts the saved template in the email queue, filled in with what the event carries" };
        if (a.type === "send_message") return { step: i + 1, type: a.type, to: renderTemplate(a.to, ctx), text: renderTemplate(a.text, ctx) };
        if (a.type === "post_page") return { step: i + 1, type: a.type, text: renderTemplate(a.text, ctx) };
        if (a.type === "append_row") return { step: i + 1, type: a.type, row: a.values.map((v) => renderTemplate(v, ctx)) };
        return { step: i + 1, type: a.type, text: "Sends the event details as JSON, signed" };
      } catch (e) { return { step: i + 1, type: a.type, error: (e as Error).message }; }
    });
  }

  /** Public hook for n8n, Zapier, Make or a form. The token in the URL is the key; only its hash is stored. */
  async receiveHook(token: string, body: unknown, ip: string) {
    const key = sha256(token).slice(0, 16);
    if (this.hookLimit.blocked(key) || this.ipLimit.blocked(ip)) throw new HttpException("Slow down", 429);
    this.hookLimit.record(key); this.ipLimit.record(ip);
    const a = await this.prisma.automation.findUnique({ where: { hookTokenHash: sha256(token) } });
    if (!a || !a.enabled) throw new NotFoundException();
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("Send a JSON object");
    const data = Object.fromEntries(Object.entries(body as object).slice(0, 50).map(([k, v]) => [k.slice(0, 60), typeof v === "object" ? JSON.stringify(v).slice(0, 500) : String(v).slice(0, 500)]));
    await this.db(a.orgId).outbox.create({ data: { topic: TOPICS.webhookReceived, aggregateId: a.id, payload: { automationId: a.id, data, receivedAt: new Date().toISOString(), nonce: randomToken().slice(0, 10) } } as never });
    return { accepted: true };
  }
}
