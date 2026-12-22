import { z } from "zod";
import { EventCatalog, platformEvents } from "./events";
import { scheduleConfig, ScheduleError, toDefinition } from "./schedule/recurrence";
import { conditionList } from "./triggers/conditions";
import { LIMITS } from "./definition";
import { DefinitionRegistry, NO_RETRY, type NodeDefinition } from "./registry";
import { t, EMPTY_OBJECT } from "./schema";

export const NODE = {
  triggerManual: "trigger.manual", triggerEvent: "trigger.event", triggerSchedule: "trigger.schedule", triggerWebhook: "trigger.webhook",
  branch: "control.branch", switch: "control.switch", join: "control.join", wait: "control.wait", loop: "control.loop", approval: "approval.human", end: "control.end",
} as const;

/** The cases of a Switch, in the order they are tried. The first one that is true fires its own output; if none is, `default` does. */
export const SWITCH_CASES = ["case_1", "case_2", "case_3", "case_4", "case_5"] as const;
export const switchConfig = z.object({
  case_1: z.string().min(1).max(500), case_2: z.string().min(1).max(500).optional(), case_3: z.string().min(1).max(500).optional(),
  case_4: z.string().min(1).max(500).optional(), case_5: z.string().min(1).max(500).optional(),
}).strict();

export const joinConfig = z.object({ mode: z.enum(["all", "any", "n_of"]).default("all"), n: z.number().int().min(1).max(100).optional() }).strict()
  .refine((c) => c.mode !== "n_of" || c.n !== undefined, { message: "n_of needs n" });
export const loopConfig = z.object({ maxIterations: z.number().int().min(1).max(LIMITS.loopIterations) }).strict();

const engine = { sideEffect: "none" as const, timeoutMs: 5_000, retry: NO_RETRY, execution: "engine" as const, version: 1, compatibleFrom: 1 };
const DAY = 24 * 3600_000;

/**
 * The control nodes. The interpreter itself runs these (execution: "engine"), so they have no handler to register.
 * Business nodes are registered by the modules that own the business logic (see nodes/rejection-rate.ts).
 */
export function createDefaultRegistry(events: EventCatalog = platformEvents()): DefinitionRegistry {
  const r = new DefinitionRegistry();
  const trigger = <C>(d: Omit<NodeDefinition<C>, "category" | "input" | "inputs" | keyof typeof engine>) => r.register<C>({ ...engine, ...d, category: "trigger", input: EMPTY_OBJECT, inputs: [] } as NodeDefinition<C>);

  trigger({
    type: NODE.triggerManual, name: "Manual start", description: "Started by a person pressing Run. The payload they give is available as `trigger`.",
    config: z.object({}).strict(), output: t.any(), outputs: ["default"],
  });
  trigger({
    type: NODE.triggerEvent, name: "Business event", description: "Started when an event of this type happens in the company. The event's fields are available as `trigger`.",
    config: z.object({ topic: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/), filter: z.string().max(500).optional(), conditions: conditionList.optional(), match: z.enum(["all", "any"]).optional() }).strict(),
    output: (c: { topic: string }) => events.get(c.topic) ?? t.any(),
    validate: (c: { topic: string }) => events.get(c.topic) ? [] : [{ level: "warning", code: "unknown_event", message: `Nothing in the platform emits "${c.topic}" yet, so its fields cannot be checked` }],
    exprFields: ["filter"], outputs: ["default"],
  });
  trigger({
    type: NODE.triggerSchedule, name: "Schedule", description: "Started once or repeatedly at set times: one time, every n minutes, daily, weekly, monthly or cron, in a time zone, between optional start and end dates.",
    config: scheduleConfig,
    validate: (c: unknown) => { try { toDefinition(c, new Date()); return []; } catch (e) { if (e instanceof ScheduleError) return [{ level: "error" as const, code: "bad_schedule", message: e.message }]; throw e; } },
    output: t.object({ scheduledFor: t.req(t.datetime()) }), outputs: ["default"],
  });
  trigger({
    type: NODE.triggerWebhook, name: "Incoming webhook", description: "Started by a call to the workflow's secret URL. The body is available as `trigger.data`.",
    config: z.object({ ratePerMinute: z.number().int().min(1).max(6000).optional() }).strict(), output: t.object({ data: t.opt(t.any()), receivedAt: t.req(t.datetime()) }), outputs: ["default"],
  });

  r.register({
    ...engine, type: NODE.branch, name: "If / else", category: "conditional", description: "Sends the run down `true` or `false` depending on a condition.",
    input: EMPTY_OBJECT, output: t.object({ result: t.req(t.boolean()) }), config: z.object({ expr: z.string().min(1).max(500) }).strict(),
    exprFields: ["expr"], inputs: ["in"], outputs: ["true", "false"],
  });
  r.register({
    ...engine, type: NODE.switch, name: "Switch", category: "conditional",
    description: "Tries up to five conditions in order and sends the run down the output of the first one that is true, or `default` when none is. Use it instead of a chain of If / else.",
    input: EMPTY_OBJECT, output: t.object({ matched: t.req(t.string()) }), config: switchConfig,
    exprFields: [...SWITCH_CASES], inputs: ["in"], outputs: [...SWITCH_CASES, "default"],
  });
  r.register({
    ...engine, type: NODE.join, name: "Join", category: "processing", description: "Waits for parallel branches. `all`: every branch ran. `any`: the first one. `n_of`: n of them.",
    input: EMPTY_OBJECT, output: EMPTY_OBJECT, config: joinConfig, inputs: ["in"], outputs: ["default"],
  });
  r.register({
    ...engine, type: NODE.wait, name: "Wait", category: "processing", description: "Pauses the run for a fixed time without holding a worker.",
    input: EMPTY_OBJECT, output: EMPTY_OBJECT, config: z.object({ ms: z.number().int().min(1000).max(30 * DAY) }).strict(), inputs: ["in"], outputs: ["default"],
    timeoutMs: 30 * DAY + 60_000,
  });
  r.register({
    ...engine, type: NODE.loop, name: "Repeat", category: "conditional",
    description: "The only way to go round again. Fires `again` up to maxIterations times, then `done`. Only a connection leaving `again` may point back at an earlier node.",
    input: EMPTY_OBJECT, output: t.object({ iteration: t.req(t.number()) }), config: loopConfig, inputs: ["in"], outputs: ["again", "done"],
  });
  r.register({
    ...engine, type: NODE.approval, name: "Human approval", category: "approval", description: "Pauses until a person with the right role approves or rejects. There is no auto-approve.",
    input: t.object({ title: t.req(t.string()), summary: t.opt(t.string()) }),
    output: t.object({ decision: t.req(t.string()), decidedBy: t.opt(t.string()), comment: t.opt(t.string()) }),
    config: z.object({
      assigneeRole: z.enum(["owner", "manager", "supervisor"]).default("manager"),
      timeoutMs: z.number().int().min(60_000).max(30 * DAY).default(2 * DAY),
      onTimeout: z.enum(["reject", "escalate"]).default("reject"),
    }).strict(),
    inputs: ["in"], outputs: ["approved", "rejected", "timeout"], timeoutMs: 30 * DAY + 60_000,
  });
  r.register({
    ...engine, type: NODE.end, name: "End", category: "terminal", description: "Ends this path of the workflow.",
    input: EMPTY_OBJECT, output: EMPTY_OBJECT, config: z.object({ outcome: z.enum(["success", "failure"]).default("success") }).strict(), inputs: ["in"], outputs: [],
  });
  return r;
}
