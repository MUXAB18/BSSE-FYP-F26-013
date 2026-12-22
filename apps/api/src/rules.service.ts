import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { type PrismaClient, Prisma } from "@exora/db";
import { rules } from "@exora/domain";
import { can, type RuleAction, type RuleDefinition, type RuleSetName, type createRuleBody, type newRuleVersionBody, type firingListQuery, type ruleListQuery } from "@exora/shared";
import type { z } from "zod";
import { ApprovalsService, type Who } from "./approvals.service";
import { audit } from "./audit";
import { decodeCursor, encodeCursor, pageOf } from "./flow-support";
import { InvoicesService } from "./invoices.service";
import { RuleFacts } from "./rule-facts";
import { PRISMA } from "./tokens";

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
const MAX_ATTEMPTS = 3, CLAIM_STALE_MS = 5 * 60_000;
const day = (d: Date) => d.toISOString().slice(0, 10);

export interface RuleDto {
  id: string; ruleSet: RuleSetName; name: string; description: string | null; priority: number; activeVersionNo: number | null; latestVersionNo: number;
  activatedBy: string | null; activatedAt: string | null; definition: RuleDefinition; createdAt: string;
  versions?: { versionNo: number; priority: number; note: string | null; createdBy: string | null; createdAt: string }[];
}
export interface Applied { ruleId: string; ruleName: string; actionIndex: number; action: string; outcome: "done" | "skipped" | "failed" | "already"; resultRef?: string; message?: string }

/**
 * Business rules (Chunk 11, docs/RULES.md). Rules are stored as immutable versions of plain data; the evaluator in @exora/domain reads them and nothing
 * else runs. What a matching rule does is a short menu of actions, and each action goes through the service that owns the thing: the approval center for
 * approvals, the invoice service for invoice drafts, the outbox for events. A rule therefore cannot do anything its owner's role could not do by hand.
 */
@Injectable()
export class RulesService {
  now: () => Date = () => new Date();
  private readonly facts: RuleFacts;
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(ApprovalsService) private readonly approvals: ApprovalsService, @Inject(InvoicesService) private readonly invoices: InvoicesService) {
    this.facts = new RuleFacts(prisma, invoices);
  }
  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 20_000, maxWait: 10_000 });
  }

  // ---- authoring ---------------------------------------------------------------------------------------------------------------

  validate(ruleSet: RuleSetName, definition: unknown) { const r = rules.validateDefinition(definition, ruleSet); return { ok: r.ok, issues: r.issues }; }
  private mustBeValid(ruleSet: RuleSetName, definition: unknown): RuleDefinition {
    const r = rules.validateDefinition(definition, ruleSet);
    if (!r.ok || !r.definition) throw new UnprocessableEntityException({ message: "The rule has problems", errors: r.issues.map((i) => `${i.path || "rule"}: ${i.message}`), issues: r.issues });
    return r.definition;
  }
  private dto(rule: Prisma.BusinessRuleGetPayload<object>, versions: Prisma.BusinessRuleVersionGetPayload<object>[], withVersions = false): RuleDto {
    const sorted = [...versions].sort((a, b) => b.versionNo - a.versionNo);
    const shown = sorted.find((v) => v.versionNo === rule.activeVersionNo) ?? sorted[0]!;
    return {
      id: rule.id, ruleSet: rule.ruleSet as RuleSetName, name: rule.name, description: rule.description, priority: shown.priority, activeVersionNo: rule.activeVersionNo, latestVersionNo: sorted[0]!.versionNo,
      activatedBy: rule.activatedBy, activatedAt: rule.activatedAt?.toISOString() ?? null, definition: shown.definition as unknown as RuleDefinition, createdAt: rule.createdAt.toISOString(),
      ...(withVersions ? { versions: sorted.map((v) => ({ versionNo: v.versionNo, priority: v.priority, note: v.note, createdBy: v.createdBy, createdAt: v.createdAt.toISOString() })) } : {}),
    };
  }

  async create(who: Who, b: z.infer<typeof createRuleBody>): Promise<RuleDto> {
    const def = this.mustBeValid(b.ruleSet, b.definition);
    try {
      return await this.tx(who.orgId, async (tx) => {
        const rule = await tx.businessRule.create({ data: { orgId: who.orgId, ruleSet: b.ruleSet, name: b.name, description: b.description ?? null, createdBy: who.userId } });
        const v = await tx.businessRuleVersion.create({ data: { orgId: who.orgId, ruleId: rule.id, versionNo: 1, priority: b.priority, definition: def as unknown as Prisma.InputJsonValue, note: b.note ?? null, createdBy: who.userId } });
        await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: "rule.created", entity: "business_rule", entityId: rule.id, meta: { ruleSet: b.ruleSet, name: b.name } });
        return this.dto(rule, [v], true);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ConflictException("A rule with that name already exists in this rule set");
      throw e;
    }
  }

  async addVersion(who: Who, ruleId: string, b: z.infer<typeof newRuleVersionBody>): Promise<RuleDto> {
    return this.tx(who.orgId, async (tx) => {
      const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM business_rules WHERE id = ${ruleId}::uuid AND org_id = ${who.orgId}::uuid FOR UPDATE`;
      if (!hit.length) throw new NotFoundException("Rule not found");
      const rule = await tx.businessRule.findFirstOrThrow({ where: { id: ruleId, orgId: who.orgId } });
      const def = this.mustBeValid(rule.ruleSet as RuleSetName, b.definition);
      const last = await tx.businessRuleVersion.findFirstOrThrow({ where: { ruleId, orgId: who.orgId }, orderBy: { versionNo: "desc" } });
      await tx.businessRuleVersion.create({ data: { orgId: who.orgId, ruleId, versionNo: last.versionNo + 1, priority: b.priority ?? last.priority, definition: def as unknown as Prisma.InputJsonValue, note: b.note ?? null, createdBy: who.userId } });
      await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: "rule.version_added", entity: "business_rule", entityId: ruleId, meta: { versionNo: last.versionNo + 1 } });
      const all = await tx.businessRuleVersion.findMany({ where: { ruleId, orgId: who.orgId } });
      return this.dto(rule, all, true);
    });
  }

  /** Switching a version on: validate again (the facts may have changed since it was written), check it does not collide with an active rule, record who. */
  async activate(who: Who, ruleId: string, versionNo?: number): Promise<RuleDto> {
    return this.tx(who.orgId, async (tx) => {
      const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM business_rules WHERE id = ${ruleId}::uuid AND org_id = ${who.orgId}::uuid FOR UPDATE`;
      if (!hit.length) throw new NotFoundException("Rule not found");
      const rule = await tx.businessRule.findFirstOrThrow({ where: { id: ruleId, orgId: who.orgId } });
      const versions = await tx.businessRuleVersion.findMany({ where: { ruleId, orgId: who.orgId } });
      const v = versionNo ? versions.find((x) => x.versionNo === versionNo) : [...versions].sort((a, b) => b.versionNo - a.versionNo)[0];
      if (!v) throw new NotFoundException("That version does not exist");
      const def = this.mustBeValid(rule.ruleSet as RuleSetName, v.definition);
      // The person switching it on must be able to do what it does: it will act with their permissions.
      for (const a of def.then) { const need = this.needs(a); if (who.role && !can(who.role, need)) throw new ForbiddenException(`Switching this rule on needs the "${need}" permission, because it will act with yours`); }
      // Serialise activations in one rule set, so two rules switched on together are checked against each other.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${who.orgId + ":" + rule.ruleSet}))`;
      const others = await this.activeRules(tx, who.orgId, rule.ruleSet as RuleSetName);
      const conflicts = rules.findConflicts({ id: rule.id, name: rule.name, priority: v.priority, definition: def }, others.filter((o) => o.id !== rule.id));
      if (conflicts.length) throw new ConflictException({ message: "This rule collides with a rule that is already on", errors: conflicts.map((c) => `${c.name}: ${c.reason}`), conflicts });
      const next = await tx.businessRule.update({ where: { id: ruleId }, data: { activeVersionNo: v.versionNo, activatedBy: who.userId, activatedAt: this.now() } });
      await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: "rule.activated", entity: "business_rule", entityId: ruleId, meta: { versionNo: v.versionNo } });
      return this.dto(next, versions, true);
    });
  }

  async deactivate(who: Who, ruleId: string): Promise<RuleDto> {
    return this.tx(who.orgId, async (tx) => {
      const rule = await tx.businessRule.findFirst({ where: { id: ruleId, orgId: who.orgId } });
      if (!rule) throw new NotFoundException("Rule not found");
      const next = await tx.businessRule.update({ where: { id: ruleId }, data: { activeVersionNo: null, activatedBy: null, activatedAt: null } });
      await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: "rule.deactivated", entity: "business_rule", entityId: ruleId, meta: {} });
      return this.dto(next, await tx.businessRuleVersion.findMany({ where: { ruleId, orgId: who.orgId } }), true);
    });
  }

  private needs(a: RuleAction) { return a.type === "create_invoice_draft" ? "orders.write" as const : a.type === "request_approval" ? "approvals.request" as const : "rules.manage" as const; }

  private async activeRules(tx: Tx, orgId: string, set: RuleSetName): Promise<(rules.RuleRef & { activatedBy: string | null })[]> {
    const rs = await tx.businessRule.findMany({ where: { orgId, ruleSet: set, activeVersionNo: { not: null } } });
    if (!rs.length) return [];
    const vs = await tx.businessRuleVersion.findMany({ where: { orgId, ruleId: { in: rs.map((r) => r.id) } } });
    const out: (rules.RuleRef & { activatedBy: string | null })[] = [];
    for (const r of rs) {
      const v = vs.find((x) => x.ruleId === r.id && x.versionNo === r.activeVersionNo);
      if (v) out.push({ id: r.id, name: r.name, priority: v.priority, versionNo: v.versionNo, definition: v.definition as unknown as RuleDefinition, activatedBy: r.activatedBy });
    }
    return out;
  }

  // ---- reading -------------------------------------------------------------------------------------------------------------------

  async list(orgId: string, q: z.infer<typeof ruleListQuery>) {
    const cur = decodeCursor(q.cursor);
    return this.tx(orgId, async (tx) => {
      const rs = await tx.businessRule.findMany({
        where: { orgId, ...(q.ruleSet ? { ruleSet: q.ruleSet } : {}), ...(q.active === undefined ? {} : q.active ? { activeVersionNo: { not: null } } : { activeVersionNo: null }),
          ...(cur ? { OR: [{ createdAt: { lt: new Date(cur.sort) } }, { createdAt: new Date(cur.sort), id: { lt: cur.id } }] } : {}) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1,
      });
      const vs = await tx.businessRuleVersion.findMany({ where: { orgId, ruleId: { in: rs.map((r) => r.id) } } });
      const page = pageOf(rs, q.limit, (r) => encodeCursor(r.createdAt, r.id));
      return { items: page.items.map((r) => this.dto(r, vs.filter((v) => v.ruleId === r.id))), nextCursor: page.nextCursor };
    });
  }

  async get(orgId: string, id: string): Promise<RuleDto> {
    return this.tx(orgId, async (tx) => {
      const r = await tx.businessRule.findFirst({ where: { id, orgId } });
      if (!r) throw new NotFoundException("Rule not found");
      return this.dto(r, await tx.businessRuleVersion.findMany({ where: { ruleId: id, orgId } }), true);
    });
  }

  async firings(orgId: string, ruleId: string, q: z.infer<typeof firingListQuery>) {
    const cur = decodeCursor(q.cursor);
    return this.tx(orgId, async (tx) => {
      if (!(await tx.businessRule.findFirst({ where: { id: ruleId, orgId }, select: { id: true } }))) throw new NotFoundException("Rule not found");
      const rows = await tx.ruleFiring.findMany({
        where: { orgId, ruleId, ...(q.entityId ? { entityKey: { endsWith: q.entityId } } : {}), ...(cur ? { OR: [{ firedAt: { lt: new Date(cur.sort) } }, { firedAt: new Date(cur.sort), id: { lt: cur.id } }] } : {}) },
        orderBy: [{ firedAt: "desc" }, { id: "desc" }], take: q.limit + 1,
      });
      const page = pageOf(rows, q.limit, (r) => encodeCursor(r.firedAt, r.id));
      return { items: page.items.map((f) => ({ id: f.id, versionNo: f.versionNo, entityKey: f.entityKey, actionIndex: f.actionIndex, action: f.action, outcome: f.outcome, resultRef: f.resultRef, detail: f.detail, firedAt: f.firedAt.toISOString() })), nextCursor: page.nextCursor };
    });
  }

  /** What a rule would do to one record, without doing it. Tests any stored version (default: the one that is on, else the newest). */
  async test(orgId: string, ruleId: string, entityId: string, versionNo?: number) {
    const { rule, v } = await this.tx(orgId, async (tx) => {
      const rule = await tx.businessRule.findFirst({ where: { id: ruleId, orgId } });
      if (!rule) throw new NotFoundException("Rule not found");
      const vs = await tx.businessRuleVersion.findMany({ where: { ruleId, orgId }, orderBy: { versionNo: "desc" } });
      const v = vs.find((x) => x.versionNo === (versionNo ?? rule.activeVersionNo ?? vs[0]!.versionNo));
      if (!v) throw new NotFoundException("That version does not exist");
      return { rule, v };
    });
    const set = rule.ruleSet as RuleSetName, now = this.now();
    const facts = await this.facts.build(orgId, set, entityId, now);
    if (!facts) throw new NotFoundException("That record does not exist in your company");
    const def = this.mustBeValid(set, v.definition);
    const res = rules.evaluateCondition(def.when, facts, { schema: rules.FACT_SCHEMAS[set], nowMs: now.getTime() });
    return {
      matched: res.matched, versionNo: v.versionNo, trace: res.trace, facts,
      wouldDo: res.matched ? def.then.map((a, i) => ({ index: i, ...this.describe(a, facts) })) : [],
    };
  }
  private describe(a: RuleAction, facts: unknown) {
    if (a.type === "raise_event") return { type: a.type, topic: a.topic, severity: a.severity, message: rules.renderTemplate(a.message, facts, 200) };
    if (a.type === "request_approval") return { type: a.type, kind: a.kind, action: rules.renderTemplate(a.action, facts, 200), title: rules.renderTemplate(a.title, facts, 120) };
    const amount = this.amount(a, facts);
    return { type: a.type, label: rules.renderTemplate(a.label, facts, 80), amountMinor: amount };
  }
  private amount(a: Extract<RuleAction, { type: "create_invoice_draft" }>, facts: unknown): number | null {
    if ("fixedMinor" in a.amount) return a.amount.fixedMinor;
    const v = rules.resolveValue(facts, a.amount.fromFact);
    return typeof v === "number" && Number.isFinite(v) ? Math.floor((v * a.amount.percent) / 100) : null;
  }

  // ---- running --------------------------------------------------------------------------------------------------------------------

  /** Applies every active rule of a set to one record. Used by the sweep, by the "apply now" endpoint and by tests. `dryRun` evaluates and records nothing. */
  async evaluateEntity(orgId: string, set: RuleSetName, entityId: string, o: { now?: Date; dryRun?: boolean } = {}): Promise<{ matched: string[]; skipped: string[]; applied: Applied[] }> {
    const now = o.now ?? this.now();
    const active = await this.tx(orgId, (tx) => this.activeRules(tx, orgId, set));
    if (!active.length) return { matched: [], skipped: [], applied: [] };
    const facts = await this.facts.build(orgId, set, entityId, now);
    if (!facts) throw new NotFoundException("That record does not exist in your company");
    const plan = rules.planRuleSet(active, facts, { schema: rules.FACT_SCHEMAS[set], nowMs: now.getTime() });
    const applied: Applied[] = [];
    if (!o.dryRun) {
      for (const m of plan.matches) {
        const rule = active.find((r) => r.id === m.rule.id)!;
        for (const [i, a] of m.rule.definition.then.entries()) applied.push(await this.apply(orgId, set, rule, i, a, facts, entityId, now));
      }
    }
    return { matched: plan.matches.map((m) => m.rule.name), skipped: plan.skipped.map((s) => s.rule.name), applied };
  }

  /** The person whose permissions an action runs with: whoever switched the rule on, if they are still on the team. */
  private async runAs(orgId: string, userId: string | null): Promise<Who | null> {
    if (!userId) return null;
    const role = await this.approvals.roleOf(orgId, userId);
    return role ? { orgId, userId, role } : null;
  }

  private async apply(orgId: string, set: RuleSetName, rule: rules.RuleRef & { activatedBy: string | null }, idx: number, a: RuleAction, facts: Record<string, unknown>, entityId: string, now: Date): Promise<Applied> {
    const base = { ruleId: rule.id, ruleName: rule.name, actionIndex: idx, action: a.type };
    const dedupeKey = rule.definition.dedupe === "daily" ? `${entityId}:${day(now)}` : entityId;
    const entityKey = `${rules.RULE_SET_ENTITY[set].entityType}:${entityId}`;
    const claim = await this.claim(orgId, rule, entityKey, dedupeKey, idx, a.type, now);
    if (claim === "already") return { ...base, outcome: "already" };
    const finish = async (outcome: "done" | "skipped" | "failed", detail: Record<string, unknown>, resultRef?: string): Promise<Applied> => {
      await this.tx(orgId, (tx) => tx.ruleFiring.updateMany({ where: { orgId, ruleId: rule.id, dedupeKey, actionIndex: idx }, data: { outcome, detail: { ...detail, attempts: claim.attempts } as Prisma.InputJsonValue, resultRef: resultRef ?? null, firedAt: now } }));
      return { ...base, outcome, resultRef, message: typeof detail.message === "string" ? detail.message : undefined };
    };
    const who = await this.runAs(orgId, rule.activatedBy);
    if (!who) return finish("failed", { message: "The person who switched this rule on is no longer on the team. Switch it on again" });
    const need = this.needs(a);
    if (!can(who.role!, need)) return finish("failed", { message: `The person who switched this rule on no longer holds "${need}"` });
    const key = `rule:${rule.id}:${dedupeKey}:${idx}`;
    try {
      if (a.type === "raise_event") {
        const order = facts.order as { id: string; code: string };
        const msg = rules.renderTemplate(a.message, facts, 200);
        await this.tx(orgId, (tx) => tx.outbox.create({ data: { orgId, topic: a.topic, aggregateId: order.id, payload: {
          ruleId: rule.id, ruleName: rule.name, ruleSet: set, entityType: rules.RULE_SET_ENTITY[set].entityType, entityId, orderId: order.id, orderCode: order.code, severity: a.severity, message: msg,
        } as Prisma.InputJsonValue } }));
        return finish("done", { message: msg });
      }
      if (a.type === "request_approval") {
        const order = facts.order as { id: string };
        const [entityType, entId] = a.entity === "order" ? ["order" as const, order.id] : [rules.RULE_SET_ENTITY[set].entityType, entityId];
        try {
          const r = await this.approvals.create(who, {
            kind: a.kind, entityType, entityId: entId, action: rules.renderTemplate(a.action, facts, 200), title: rules.renderTemplate(a.title, facts, 120),
            payload: { ruleId: rule.id, ruleName: rule.name, ruleVersion: rule.versionNo }, evidence: [{ kind: "note", label: "Raised by rule", ref: rule.name }],
            assigneeRole: a.assigneeRole, expiresInHours: a.expiresInHours, onExpiry: a.onExpiry, idempotencyKey: key,
          }, { source: "rule", sourceRef: rule.id });
          return finish("done", { message: `Asked for approval: ${r.title}` }, r.id);
        } catch (e) {
          if (e instanceof ConflictException) return finish("skipped", { message: "An approval of this kind is already open for this record" });
          throw e;
        }
      }
      // create_invoice_draft: the invoice service decides whether it is allowed (numbering, the order's value, who may), exactly as for a person.
      const order = facts.order as { id: string };
      const amountMinor = this.amount(a, facts);
      if (!amountMinor || amountMinor <= 0) return finish("skipped", { message: "The amount works out to nothing, so no invoice was drafted" });
      const inv = await this.invoices.create({ userId: who.userId!, sessionId: "", orgId, role: who.role!, ip: null, userAgent: null } as never, {
        orderId: order.id, label: rules.renderTemplate(a.label, facts, 80), amountMinor, beforeShipment: a.beforeShipment,
        dueDate: a.dueInDays === undefined ? null : day(new Date(now.getTime() + a.dueInDays * 86_400_000)),
      }, { idempotencyKey: key });
      return finish("done", { message: `Drafted ${inv.number}` }, inv.id);
    } catch (e) {
      const message = e instanceof Error ? (e as { response?: { message?: string } }).response?.message ?? e.message : String(e);
      return finish("failed", { message: typeof message === "string" ? message : "The service refused it" });
    }
  }

  /** The record that says a rule acted on this record. Taking it is what stops two sweeps (or two workers) both acting. */
  private async claim(orgId: string, rule: rules.RuleRef, entityKey: string, dedupeKey: string, idx: number, action: string, now: Date): Promise<"already" | { attempts: number }> {
    try {
      await this.tx(orgId, (tx) => tx.ruleFiring.create({ data: { orgId, ruleId: rule.id, versionNo: rule.versionNo, entityKey, dedupeKey, actionIndex: idx, action, outcome: "claimed", detail: { attempts: 1 }, firedAt: now } }));
      return { attempts: 1 };
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    }
    // Someone has been here. Retry only a failed action (up to MAX_ATTEMPTS) or a claim whose owner seems to have died.
    return this.tx(orgId, async (tx) => {
      const prior = await tx.ruleFiring.findFirst({ where: { orgId, ruleId: rule.id, dedupeKey, actionIndex: idx } });
      if (!prior) return "already" as const;
      const attempts = Number((prior.detail as { attempts?: number }).attempts ?? 1);
      const stale = prior.outcome === "claimed" && now.getTime() - prior.firedAt.getTime() > CLAIM_STALE_MS;
      if (!((prior.outcome === "failed" && attempts < MAX_ATTEMPTS) || stale)) return "already" as const;
      const took = await tx.ruleFiring.updateMany({ where: { id: prior.id, outcome: prior.outcome, firedAt: prior.firedAt }, data: { outcome: "claimed", versionNo: rule.versionNo, firedAt: now, detail: { attempts: attempts + 1 } } });
      return took.count === 1 ? { attempts: attempts + 1 } : "already" as const;
    });
  }

  // ---- the sweep ----------------------------------------------------------------------------------------------------------------------

  /** Looks at the records of every rule set that has an active rule in one company. Bounded per run; run again for the rest. */
  async sweepOrg(orgId: string, o: { now?: Date; perSet?: number } = {}): Promise<{ checked: number; applied: number; errors: number }> {
    const now = o.now ?? this.now();
    const sets = await this.tx(orgId, async (tx) => (await tx.businessRule.findMany({ where: { orgId, activeVersionNo: { not: null } }, select: { ruleSet: true }, distinct: ["ruleSet"] })).map((r) => r.ruleSet as RuleSetName));
    let checked = 0, applied = 0, errors = 0;
    for (const set of sets) {
      for (const id of await this.facts.candidates(orgId, set, o.perSet ?? 500)) {
        checked++;
        try { const r = await this.evaluateEntity(orgId, set, id, { now }); applied += r.applied.filter((a) => a.outcome === "done").length; }
        catch { errors++; }
      }
    }
    return { checked, applied, errors };
  }

  /** Every company with an active rule (found read-only across companies, then handled one company at a time). */
  async sweepAll(o: { now?: Date } = {}): Promise<{ orgs: number; checked: number; applied: number; errors: number }> {
    const orgs = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.system', 'rules-sweep', true)`;
      return tx.$queryRaw<{ org_id: string }[]>`SELECT DISTINCT org_id FROM business_rules WHERE active_version_no IS NOT NULL`;
    });
    const sum = { orgs: orgs.length, checked: 0, applied: 0, errors: 0 };
    for (const { org_id } of orgs) { const r = await this.sweepOrg(org_id, o); sum.checked += r.checked; sum.applied += r.applied; sum.errors += r.errors; }
    return sum;
  }

  // ---- buyer setting ------------------------------------------------------------------------------------------------------------------

  async setInvoiceMode(who: Who, customerId: string, mode: "auto_draft" | "approve_first") {
    return this.tx(who.orgId, async (tx) => {
      const c = await tx.customer.findFirst({ where: { id: customerId, orgId: who.orgId } });
      if (!c) throw new NotFoundException("Customer not found");
      await tx.customer.update({ where: { id: customerId }, data: { invoiceMode: mode } });
      await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: "customer.invoice_mode", entity: "customer", entityId: customerId, meta: { from: c.invoiceMode, to: mode } });
      return { customerId, invoiceMode: mode };
    });
  }
}
