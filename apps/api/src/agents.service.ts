import { BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { type PrismaClient, Prisma } from "@exora/db";
import {
  can, type AgentConfigDto, type AgentDetailDto, type AgentHealthDto, type AgentRunDto, type AgentRunStatusName, type AgentRunStepDto, type AgentStatusName, type AgentSummaryDto,
  type AgentToolDto, type AiProviderDto, type Permission, type agentRunListQuery, type updateAgentConfigBody,
} from "@exora/shared";
import {
  HARD_LIMITS, createAgentRegistry, providerSettingsFromEnv, resolveAgent, zodToJsonSchema,
  type AgentDefinition, type AgentLimits, type AgentRegistry, type EffectiveAgent, type OrgAgentConfig, type ProviderDefaults, type ProviderSettings,
} from "@exora/workflow";
import type { z } from "zod";
import type { Who } from "./approvals.service";
import { audit } from "./audit";
import { decodeCursor, encodeCursor, pageOf, type Page } from "./flow-support";
import { PRISMA } from "./tokens";

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
type ConfigRow = Prisma.AgentConfigGetPayload<object>;
type RunRow = Prisma.AgentRunGetPayload<object>;

/** Waiting plus running runs one company (or one agent) may have at once. A bound on the queue, so one company cannot fill the workers. */
export const MAX_OPEN_RUNS_PER_ORG = 20;
export const MAX_OPEN_RUNS_PER_AGENT = 5;
/** A health check older than this no longer counts: the worker that writes them may be stopped. */
export const HEALTH_FRESH_MS = 120_000;

export interface ProviderSettingsResult { providers: ProviderSettings[]; defaultId?: string; configError?: string }

const limitKeys = Object.keys(HARD_LIMITS) as (keyof AgentLimits)[];
const holdsAll = (who: Who, ps: readonly string[]) => !!who.role && ps.every((p) => can(who.role!, p as Permission));
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/** Lower-cased phrases that try to talk a model out of its rules. Not a defence by itself (the rules do not depend on the notes), just no reason to store them. */
const OVERRIDE = /ignore (all |any |the )?(previous|above|prior)|system prompt|disregard (the )?(rules|instructions)|you are now/i;

/**
 * Management of the agent framework (Chunk 12, docs/AGENTS.md): what agents exist, what a company chose for each, who started which run and what it did.
 * Nothing here calls a model. Starting a run only writes a queued row; a worker picks it up (AgentExecutor), so a slow or missing model never holds a
 * web request. What an agent may do is fixed by its definition in code; this service can only choose a model for it, lower its limits and switch
 * tools off.
 */
@Injectable()
export class AgentsService {
  now: () => Date = () => new Date();
  readonly registry: AgentRegistry = createAgentRegistry();
  /** Which model providers the operator switched on, from the server's environment. Tests replace it. */
  settings: ProviderSettingsResult;
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {
    try { this.settings = providerSettingsFromEnv(process.env); } catch (e) { this.settings = { providers: [], configError: e instanceof Error ? e.message : "The AI settings are not valid" }; }
  }
  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); }, { timeout: 20_000, maxWait: 10_000 });
  }

  // ---- helpers ---------------------------------------------------------------------------------------------------------------

  private def(id: string): AgentDefinition {
    const d = this.registry.get(id);
    if (!d) throw new NotFoundException("Agent not found");
    return d;
  }
  defaults(): ProviderDefaults { return { defaultProvider: this.settings.defaultId, models: Object.fromEntries(this.settings.providers.map((p) => [p.id, p.defaultModel])) }; }
  static toOrgConfig(row: ConfigRow | null): OrgAgentConfig {
    if (!row) return { status: "inactive", version: 0 };
    const limits: Partial<AgentLimits> = {};
    for (const [k, v] of Object.entries((row.limits ?? {}) as Record<string, unknown>)) if ((limitKeys as string[]).includes(k) && typeof v === "number") limits[k as keyof AgentLimits] = v;
    return {
      status: row.status, provider: row.provider, model: row.model, temperature: row.temperature, maxOutputTokens: row.maxOutputTokens, timeoutMs: row.timeoutMs,
      limits, disabledTools: row.disabledTools, requireApproval: row.requireApproval, extraInstructions: row.extraInstructions, version: row.version,
    };
  }
  private async loadConfigs(tx: Tx, orgId: string): Promise<Map<string, ConfigRow>> { return new Map((await tx.agentConfig.findMany({ where: { orgId } })).map((c) => [c.agentKey, c])); }
  private async healthRows() {
    const rows = await this.prisma.aiProviderStatus.findMany();
    return new Map(rows.map((r) => [r.providerId, r]));
  }

  /** Could a run started now reach a model? Plain words for what is missing. */
  readiness(cfg: OrgAgentConfig, eff: EffectiveAgent, health: Map<string, Prisma.AiProviderStatusGetPayload<object>>): { ready: boolean; reason: string | null } {
    if (this.settings.configError) return { ready: false, reason: "The server's AI settings are not valid. Ask your administrator to check them" };
    if (!this.settings.providers.length) return { ready: false, reason: "No model is connected. Local models and AI providers are switched on by the person who runs the server; the rest of Exora works without one" };
    if (cfg.status === "paused") return { ready: false, reason: "This agent is paused" };
    if (cfg.status !== "active") return { ready: false, reason: "This agent is switched off" };
    if (!eff.provider) return { ready: false, reason: "No model provider is chosen for this agent" };
    if (!this.settings.providers.some((p) => p.id === eff.provider)) return { ready: false, reason: "The chosen model provider is no longer switched on for this server" };
    if (!eff.model) return { ready: false, reason: "No model is chosen for this agent" };
    const h = health.get(eff.provider);
    if (h && this.now().getTime() - h.checkedAt.getTime() <= HEALTH_FRESH_MS && !h.ok) return { ready: false, reason: `The model provider is not responding: ${h.errorMessage ?? "no answer"}` };
    return { ready: true, reason: null };
  }

  private providerDto(p: ProviderSettings, health: Map<string, Prisma.AiProviderStatusGetPayload<object>>): AiProviderDto {
    const h = health.get(p.id), fresh = !!h && this.now().getTime() - h.checkedAt.getTime() <= HEALTH_FRESH_MS;
    return {
      id: p.id, kind: p.kind, label: p.label, defaultModel: p.defaultModel ?? null, isDefault: this.settings.defaultId === p.id,
      health: !h || !fresh ? { status: "unknown", latencyMs: null, models: [], error: null, checkedAt: iso(h?.checkedAt) }
        : { status: h.ok ? "up" : "down", latencyMs: h.latencyMs, models: (h.models as string[]) ?? [], error: h.errorKind ? { kind: h.errorKind, message: h.errorMessage ?? "" } : null, checkedAt: iso(h.checkedAt) },
    };
  }

  private configDto(row: ConfigRow | null): AgentConfigDto {
    const c = AgentsService.toOrgConfig(row);
    return {
      status: c.status, provider: c.provider ?? null, model: c.model ?? null, temperature: c.temperature ?? null, maxOutputTokens: c.maxOutputTokens ?? null, timeoutMs: c.timeoutMs ?? null,
      limits: { ...c.limits } as Record<string, number>, disabledTools: c.disabledTools ?? [], requireApproval: c.requireApproval ?? false, extraInstructions: c.extraInstructions ?? null,
      version: c.version ?? 0, updatedAt: iso(row?.updatedAt),
    };
  }

  private summary(def: AgentDefinition, row: ConfigRow | null, health: Map<string, Prisma.AiProviderStatusGetPayload<object>>, last: RunRow | null): AgentSummaryDto {
    const cfg = AgentsService.toOrgConfig(row), eff = resolveAgent(def, cfg, this.defaults()), r = this.readiness(cfg, eff, health);
    return {
      id: def.id, name: def.name, description: def.description, role: def.role, audience: def.audience, status: cfg.status, provider: eff.provider, model: eff.model,
      approval: { required: eff.handoff.required, kind: eff.handoff.kind, alwaysRequired: def.handoff.required === "always" }, toolCount: eff.tools.length, permissionScope: [...def.permissionScope],
      readiness: r, lastRun: last ? { id: last.id, status: last.status, finishedAt: iso(last.finishedAt) } : null,
    };
  }

  // ---- reading ---------------------------------------------------------------------------------------------------------------

  async list(who: Who): Promise<{ items: AgentSummaryDto[]; providers: AiProviderDto[] }> {
    const health = await this.healthRows();
    const { configs, last } = await this.tx(who.orgId, async (tx) => {
      const mine = who.role && can(who.role, "agents.manage") ? {} : { actorUserId: who.userId ?? "00000000-0000-0000-0000-000000000000" };
      const runs = await tx.agentRun.findMany({ where: { orgId: who.orgId, mode: "live", ...mine }, distinct: ["agentKey"], orderBy: [{ agentKey: "asc" }, { createdAt: "desc" }] });
      return { configs: await this.loadConfigs(tx, who.orgId), last: new Map(runs.map((r) => [r.agentKey, r])) };
    });
    return { items: this.registry.list().map((d) => this.summary(d, configs.get(d.id) ?? null, health, last.get(d.id) ?? null)), providers: this.settings.providers.map((p) => this.providerDto(p, health)) };
  }

  async get(who: Who, id: string): Promise<AgentDetailDto> {
    const def = this.def(id), health = await this.healthRows();
    const row = await this.tx(who.orgId, (tx) => tx.agentConfig.findUnique({ where: { orgId_agentKey: { orgId: who.orgId, agentKey: id } } }));
    const base = this.summary(def, row, health, null), cfg = AgentsService.toOrgConfig(row), eff = resolveAgent(def, cfg, this.defaults());
    const disabled = new Set(cfg.disabledTools ?? []);
    const tools: AgentToolDto[] = def.tools.map((g) => {
      const t = this.registry.tools.get(g.tool)!;
      return { id: t.id, description: t.description, permission: t.permission, omit: g.omit ?? [], enabled: !disabled.has(g.tool), withheld: t.permission && !holdsAll(who, [t.permission]) ? `Needs ${t.permission}, which your role does not have` : null };
    });
    return {
      ...base, instructions: def.instructions, tools, config: this.configDto(row),
      limits: { definition: { ...def.limits }, effective: { ...eff.limits }, hardCaps: { ...HARD_LIMITS } },
      inputSchema: zodToJsonSchema(def.input), outputSchema: zodToJsonSchema(def.output), sampleInput: def.sampleInput,
    };
  }

  async providers(): Promise<{ items: AiProviderDto[]; configError: string | null }> {
    const health = await this.healthRows();
    return { items: this.settings.providers.map((p) => this.providerDto(p, health)), configError: this.settings.configError ?? null };
  }

  async health(who: Who): Promise<AgentHealthDto> {
    const health = await this.healthRows(), since = new Date(this.now().getTime() - 24 * 3_600_000);
    const { configs, groups, open, oldest } = await this.tx(who.orgId, async (tx) => ({
      configs: await this.loadConfigs(tx, who.orgId),
      groups: await tx.agentRun.groupBy({ by: ["agentKey", "status"], where: { orgId: who.orgId, mode: "live", createdAt: { gte: since } }, _count: { _all: true } }),
      open: await tx.agentRun.groupBy({ by: ["status"], where: { orgId: who.orgId, status: { in: ["queued", "running"] } }, _count: { _all: true } }),
      oldest: await tx.agentRun.findFirst({ where: { orgId: who.orgId, status: "queued" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    }));
    const zero = (): Record<AgentRunStatusName, number> => ({ queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0, timed_out: 0 });
    return {
      providers: this.settings.providers.map((p) => this.providerDto(p, health)),
      queue: { queued: open.find((o) => o.status === "queued")?._count._all ?? 0, running: open.find((o) => o.status === "running")?._count._all ?? 0, oldestQueuedSeconds: oldest ? Math.max(0, Math.round((this.now().getTime() - oldest.createdAt.getTime()) / 1000)) : null },
      agents: this.registry.list().map((d) => {
        const cfg = AgentsService.toOrgConfig(configs.get(d.id) ?? null), r = this.readiness(cfg, resolveAgent(d, cfg, this.defaults()), health), counts = zero();
        for (const g of groups.filter((x) => x.agentKey === d.id)) counts[g.status] = g._count._all;
        return { id: d.id, name: d.name, status: cfg.status, ready: r.ready, reason: r.reason, last24h: counts };
      }),
    };
  }

  // ---- changing what a company chose -------------------------------------------------------------------------------------------

  async updateConfig(who: Who, id: string, b: z.infer<typeof updateAgentConfigBody>): Promise<AgentDetailDto> {
    const def = this.def(id), problems: string[] = [];
    if (b.provider) {
      if (!this.settings.providers.length) problems.push("provider: no model provider is switched on for this server");
      else if (!this.settings.providers.some((p) => p.id === b.provider)) problems.push(`provider: choose one of ${this.settings.providers.map((p) => p.id).join(", ")}`);
    }
    for (const [k, v] of Object.entries(b.limits ?? {}) as [keyof AgentLimits, number][]) {
      if (!limitKeys.includes(k)) problems.push(`limits.${k}: not a limit`);
      else if (v > def.limits[k]) problems.push(`limits.${k}: this agent allows at most ${def.limits[k]}`);
    }
    const own = new Set(def.tools.map((g) => g.tool));
    for (const t of b.disabledTools ?? []) if (!own.has(t)) problems.push(`disabledTools: ${t} is not one of this agent's tools`);
    if (b.extraInstructions && OVERRIDE.test(b.extraInstructions)) problems.push("extraInstructions: notes cannot tell the agent to ignore its rules");
    if (b.timeoutMs != null && b.timeoutMs > def.limits.maxExecutionMs) problems.push(`timeoutMs: at most ${def.limits.maxExecutionMs}`);
    if (b.maxOutputTokens != null && b.maxOutputTokens > def.limits.maxOutputTokens) problems.push(`maxOutputTokens: at most ${def.limits.maxOutputTokens}`);
    if (problems.length) throw new UnprocessableEntityException({ message: "Those settings are not allowed for this agent", errors: problems, issues: problems.map((p) => ({ path: p.split(":")[0], message: p.slice(p.indexOf(":") + 2) })) });

    await this.tx(who.orgId, async (tx) => {
      const prior = await tx.agentConfig.findUnique({ where: { orgId_agentKey: { orgId: who.orgId, agentKey: id } } });
      const merged: Prisma.AgentConfigUncheckedCreateInput = {
        orgId: who.orgId, agentKey: id, status: prior?.status ?? "inactive",
        provider: b.provider !== undefined ? b.provider : prior?.provider ?? null, model: b.model !== undefined ? b.model : prior?.model ?? null,
        temperature: b.temperature !== undefined ? b.temperature : prior?.temperature ?? null, maxOutputTokens: b.maxOutputTokens !== undefined ? b.maxOutputTokens : prior?.maxOutputTokens ?? null,
        timeoutMs: b.timeoutMs !== undefined ? b.timeoutMs : prior?.timeoutMs ?? null,
        limits: (b.limits !== undefined ? b.limits : (prior?.limits as Record<string, number> | undefined) ?? {}) as Prisma.InputJsonValue,
        disabledTools: b.disabledTools !== undefined ? [...new Set(b.disabledTools)] : prior?.disabledTools ?? [], requireApproval: b.requireApproval ?? prior?.requireApproval ?? false,
        extraInstructions: b.extraInstructions !== undefined ? b.extraInstructions : prior?.extraInstructions ?? null,
        version: (prior?.version ?? 0) + 1, updatedBy: who.userId,
      };
      await tx.agentConfig.upsert({ where: { orgId_agentKey: { orgId: who.orgId, agentKey: id } }, create: merged, update: { ...merged, orgId: undefined, agentKey: undefined } });
      await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: "agent.config_updated", entity: "agent", entityId: id, meta: {
        changed: Object.keys(b), provider: merged.provider ?? null, model: merged.model ?? null, version: merged.version, ...(b.disabledTools ? { disabledTools: merged.disabledTools } : {}),
      } });
    });
    return this.get(who, id);
  }

  async setStatus(who: Who, id: string, status: AgentStatusName): Promise<AgentDetailDto> {
    const def = this.def(id);
    await this.tx(who.orgId, async (tx) => {
      const prior = await tx.agentConfig.findUnique({ where: { orgId_agentKey: { orgId: who.orgId, agentKey: id } } });
      if ((prior?.status ?? "inactive") === status) throw new ConflictException(`This agent is already ${status === "active" ? "active" : status === "paused" ? "paused" : "switched off"}`);
      if (status === "active") {
        const cfg = AgentsService.toOrgConfig(prior), eff = resolveAgent(def, { ...cfg, status: "active" }, this.defaults());
        if (!this.settings.providers.length) throw new UnprocessableEntityException("No model is connected on this server, so this agent cannot be switched on. Everything else in Exora keeps working without one");
        if (!eff.provider || !this.settings.providers.some((p) => p.id === eff.provider)) throw new UnprocessableEntityException("Choose a model provider for this agent first");
        if (!eff.model) throw new UnprocessableEntityException("Choose a model for this agent first");
      }
      await tx.agentConfig.upsert({
        where: { orgId_agentKey: { orgId: who.orgId, agentKey: id } },
        create: { orgId: who.orgId, agentKey: id, status, version: 1, updatedBy: who.userId },
        update: { status, version: { increment: 1 }, updatedBy: who.userId },
      });
      await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: status === "active" ? "agent.activated" : status === "paused" ? "agent.paused" : "agent.deactivated", entity: "agent", entityId: id, meta: { from: prior?.status ?? "inactive", to: status } });
    });
    return this.get(who, id);
  }

  // ---- runs -------------------------------------------------------------------------------------------------------------------

  /**
   * Queues a run. `live` runs need an active agent and may be handed to a person; `test` runs work on an inactive agent too and are never handed over
   * or announced. The run acts as the person who started it: the agent can read nothing that person could not.
   */
  async startRun(who: Who, id: string, rawInput: unknown, o: { mode: "live" | "test"; idempotencyKey?: string; source?: "api" | "workflow" } ): Promise<AgentRunDto> {
    const def = this.def(id);
    if (!who.userId || !who.role) throw new ForbiddenException("Sign in to run an agent");
    const missing = def.permissionScope.filter((p) => !can(who.role!, p as Permission));
    if (missing.length) throw new ForbiddenException(`This agent reads data your role may not see (${missing.join(", ")})`);
    const parsed = def.input.safeParse(rawInput);
    if (!parsed.success) throw new BadRequestException({ message: "The input does not fit this agent", issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    try {
      return await this.tx(who.orgId, async (tx) => {
        if (o.idempotencyKey) {
          const prior = await tx.agentRun.findFirst({ where: { orgId: who.orgId, idempotencyKey: o.idempotencyKey } });
          if (prior) { if (prior.agentKey !== id || prior.actorUserId !== who.userId) throw new ConflictException("That idempotency key was used for a different run"); return (await this.dtos(tx, [prior]))[0]!; }
        }
        const row = await tx.agentConfig.findUnique({ where: { orgId_agentKey: { orgId: who.orgId, agentKey: id } } });
        const cfg = AgentsService.toOrgConfig(row), eff = resolveAgent(def, cfg, this.defaults());
        if (cfg.status === "paused") throw new ConflictException("This agent is paused. Resume it to run it, even as a test");
        if (o.mode === "live" && cfg.status !== "active") throw new ConflictException("This agent is switched off. Switch it on to run it, or run a test");
        if (!this.settings.providers.length) throw new UnprocessableEntityException("No model is connected on this server. Local models and AI providers are switched on by the person who runs the server");
        if (!eff.provider || !eff.model) throw new UnprocessableEntityException(`${!eff.provider ? "No model provider" : "No model"} is chosen for this agent`);
        const bytes = Buffer.byteLength(JSON.stringify(parsed.data));
        if (bytes > eff.limits.maxInputBytes) throw new BadRequestException(`The input is larger than this agent accepts (${eff.limits.maxInputBytes} bytes)`);
        const [org, mine] = await Promise.all([
          tx.agentRun.count({ where: { orgId: who.orgId, status: { in: ["queued", "running"] } } }),
          tx.agentRun.count({ where: { orgId: who.orgId, agentKey: id, status: { in: ["queued", "running"] } } }),
        ]);
        if (org >= MAX_OPEN_RUNS_PER_ORG || mine >= MAX_OPEN_RUNS_PER_AGENT) throw new HttpException("Too many agent runs are waiting. Wait for some to finish, or cancel one", 429);
        const run = await tx.agentRun.create({ data: {
          orgId: who.orgId, agentKey: id, configVersion: cfg.version ?? 0, mode: o.mode, actorUserId: who.userId!, source: o.source ?? "api", idempotencyKey: o.idempotencyKey ?? null,
          input: parsed.data as Prisma.InputJsonValue, createdAt: this.now(),
        } });
        await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: o.mode === "test" ? "agent.test_requested" : "agent.run_requested", entity: "agent_run", entityId: run.id, meta: { agent: id, mode: o.mode } });
        return (await this.dtos(tx, [run]))[0]!;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && o.idempotencyKey) {
        const prior = await this.tx(who.orgId, (tx) => tx.agentRun.findFirst({ where: { orgId: who.orgId, idempotencyKey: o.idempotencyKey } }));
        if (prior && prior.agentKey === id && prior.actorUserId === who.userId) return this.tx(who.orgId, async (tx) => (await this.dtos(tx, [prior]))[0]!);
        throw new ConflictException("That idempotency key was used for a different run");
      }
      throw e;
    }
  }

  async test(who: Who, id: string, input: unknown): Promise<AgentRunDto> { return this.startRun(who, id, input ?? this.def(id).sampleInput, { mode: "test" }); }

  private canSee(who: Who, r: Pick<RunRow, "actorUserId">) { return !!who.role && (can(who.role, "agents.manage") || r.actorUserId === who.userId); }

  private async dtos(tx: Tx, rows: RunRow[], steps?: Map<string, AgentRunStepDto[]>): Promise<AgentRunDto[]> {
    const ids = [...new Set(rows.map((r) => r.approvalId).filter((x): x is string => !!x))];
    const approvals = ids.length ? new Map((await tx.approvalRequest.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, kind: true } })).map((a) => [a.id, a])) : new Map();
    return rows.map((r) => {
      const a = r.approvalId ? approvals.get(r.approvalId) : null;
      return {
        id: r.id, agentId: r.agentKey, agentName: this.registry.get(r.agentKey)?.name ?? r.agentKey, mode: r.mode as "live" | "test", status: r.status, actorUserId: r.actorUserId, source: r.source as "api" | "workflow",
        input: r.input, result: r.result ?? null, error: r.errorKind ? { kind: r.errorKind, message: r.errorMessage ?? "" } : null, usage: (r.usage ?? {}) as Record<string, unknown>, effective: (r.effective ?? {}) as Record<string, unknown>,
        approval: a ? { id: a.id, status: a.status, kind: a.kind as never } : null, createdAt: r.createdAt.toISOString(), startedAt: iso(r.startedAt), finishedAt: iso(r.finishedAt), cancelRequested: !!r.cancelRequestedAt,
        ...(steps ? { steps: steps.get(r.id) ?? [] } : {}),
      };
    });
  }

  async listRuns(who: Who, q: z.infer<typeof agentRunListQuery>): Promise<Page<AgentRunDto>> {
    const cur = decodeCursor(q.cursor), manage = !!who.role && can(who.role, "agents.manage");
    if (q.agentId) this.def(q.agentId);
    return this.tx(who.orgId, async (tx) => {
      const rows = await tx.agentRun.findMany({
        where: {
          orgId: who.orgId, ...(manage ? (q.actorUserId ? { actorUserId: q.actorUserId } : {}) : { actorUserId: who.userId ?? "00000000-0000-0000-0000-000000000000" }),
          ...(q.agentId ? { agentKey: q.agentId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.mode ? { mode: q.mode } : {}),
          ...(cur ? { OR: [{ createdAt: { lt: new Date(cur.sort) } }, { createdAt: new Date(cur.sort), id: { lt: cur.id } }] } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1,
      });
      const page = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
      return { items: await this.dtos(tx, page.items), nextCursor: page.nextCursor };
    });
  }

  async getRun(who: Who, runId: string): Promise<AgentRunDto> {
    return this.tx(who.orgId, async (tx) => {
      const r = await tx.agentRun.findFirst({ where: { id: runId, orgId: who.orgId } });
      if (!r || !this.canSee(who, r)) throw new NotFoundException("Run not found");
      const steps = await tx.agentRunStep.findMany({ where: { runId, orgId: who.orgId }, orderBy: { seq: "asc" }, take: 500 });
      const map = new Map([[runId, steps.map((s): AgentRunStepDto => ({ seq: s.seq, kind: s.kind, name: s.name, status: s.status, durationMs: s.durationMs, detail: (s.detail ?? {}) as Record<string, unknown>, at: s.createdAt.toISOString() }))]]);
      return (await this.dtos(tx, [r], map))[0]!;
    });
  }

  /** A waiting run is cancelled at once. A running one is flagged, and the worker stops it at its next step (within a second or two, or when the model call it is waiting on is aborted). */
  async cancelRun(who: Who, runId: string, reason?: string): Promise<AgentRunDto> {
    return this.tx(who.orgId, async (tx) => {
      const hit = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM agent_runs WHERE id = ${runId}::uuid AND org_id = ${who.orgId}::uuid FOR UPDATE`;
      const r = hit.length ? await tx.agentRun.findFirst({ where: { id: runId, orgId: who.orgId } }) : null;
      if (!r || !this.canSee(who, r)) throw new NotFoundException("Run not found");
      if (r.status !== "queued" && r.status !== "running") throw new ConflictException("This run has already finished");
      const at = this.now();
      let next = r;
      if (r.status === "queued") {
        next = await tx.agentRun.update({ where: { id: r.id }, data: { status: "cancelled", errorKind: "cancelled", errorMessage: reason ? `Cancelled: ${reason}` : "Cancelled before it started", finishedAt: at, cancelRequestedAt: at } });
        if (r.mode === "live") await tx.outbox.create({ data: { orgId: who.orgId, topic: "agent.run_completed", aggregateId: r.id, payload: { runId: r.id, agentId: r.agentKey, status: "cancelled", errorKind: "cancelled" } } });
      } else if (!r.cancelRequestedAt) {
        next = await tx.agentRun.update({ where: { id: r.id }, data: { cancelRequestedAt: at } });
      }
      await audit(tx, { orgId: who.orgId, actorUserId: who.userId, action: "agent.run_cancel_requested", entity: "agent_run", entityId: r.id, meta: { agent: r.agentKey, wasStatus: r.status, ...(reason ? { reason } : {}) } });
      return (await this.dtos(tx, [next]))[0]!;
    });
  }
}
