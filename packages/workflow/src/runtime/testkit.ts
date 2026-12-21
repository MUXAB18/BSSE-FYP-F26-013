import { z } from "zod";
import { NO_RETRY, type NodeDefinition } from "../registry";
import { PermanentError, RetryableError, type NodeContext } from "../handler";
import { t } from "../schema";
import { testRegistry } from "../testkit";

/** What the test handlers did, so a test can say "this ran exactly once" or "at most 2 at a time". */
export const probe = { calls: [] as { node: string; attempt: number; exec: string }[], effects: [] as string[], inflight: 0, peak: 0, aborted: 0, ctxs: [] as NodeContext[] };
export const resetProbe = () => { probe.calls = []; probe.effects = []; probe.inflight = 0; probe.peak = 0; probe.aborted = 0; probe.ctxs = []; };

const config = z.object({ failTimes: z.number().int().default(0), permanent: z.boolean().default(false), sleepMs: z.number().int().default(0), ignoreSignal: z.boolean().default(false), waitForCancel: z.boolean().default(false), logSecret: z.boolean().default(false) }).strict();
const base = { version: 1, compatibleFrom: 1, category: "processing" as const, input: t.object({ n: t.req(t.number()), note: t.opt(t.string()) }), output: t.object({ value: t.req(t.number()) }), config, inputs: ["in"], outputs: ["default"], execution: "handler" as const };
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res) => { const id = setTimeout(res, ms); signal?.addEventListener("abort", () => { clearTimeout(id); res(); }, { once: true }); });

async function behave(ctx: NodeContext, input: { n: number }, cfg: z.infer<typeof config>, effect: boolean) {
  probe.calls.push({ node: ctx.nodeId, attempt: ctx.attempt, exec: ctx.executionId });
  probe.ctxs.push(ctx);
  probe.inflight++; probe.peak = Math.max(probe.peak, probe.inflight);
  try {
    if (cfg.logSecret) ctx.log("info", "calling provider", { password: "hunter2", url: "https://x.test/send?token=abc1234567890" });
    if (cfg.sleepMs) await sleep(cfg.sleepMs, cfg.ignoreSignal ? undefined : ctx.signal);
    if (cfg.waitForCancel) await new Promise<void>((res) => ctx.signal.addEventListener("abort", () => { probe.aborted++; res(); }, { once: true }));
    if (effect) probe.effects.push(`${ctx.executionId}:${ctx.nodeId}`);
    if (cfg.permanent) throw new PermanentError("bad data");
    if (ctx.attempt <= cfg.failTimes) throw new RetryableError("flaky provider");
    return { output: { value: input.n + 1 } };
  } finally { probe.inflight--; }
}

/** The real example registry plus four small node types that exercise success, failure, retry, timeout and side effects. */
export function runtimeRegistry() {
  const { defs, impls } = testRegistry();
  const step: NodeDefinition<z.infer<typeof config>> = { ...base, type: "rt.step", name: "Step", description: "Adds one.", sideEffect: "none", timeoutMs: 2_000, retry: { maxAttempts: 3, backoff: "exponential", initialMs: 20, maxMs: 100 } };
  const slow: NodeDefinition<z.infer<typeof config>> = { ...base, type: "rt.slow", name: "Slow step", description: "Has a short timeout.", sideEffect: "none", timeoutMs: 80, retry: { maxAttempts: 2, backoff: "fixed", initialMs: 10, maxMs: 10 } };
  const effect: NodeDefinition<z.infer<typeof config>> = { ...base, type: "rt.effect", name: "Effect", category: "action", description: "Does something that cannot be undone.", sideEffect: "external", onAmbiguous: "hold", timeoutMs: 2_000, retry: { maxAttempts: 3, backoff: "fixed", initialMs: 10, maxMs: 10 } };
  const secure: NodeDefinition<z.infer<typeof config>> = { ...base, type: "rt.secure", name: "Secure", description: "Needs a permission.", sideEffect: "none", permission: "org.settings", timeoutMs: 2_000, retry: NO_RETRY };
  for (const d of [step, slow, effect, secure]) {
    defs.register(d);
    impls.register({ type: d.type, version: 1, execute: (ctx, input, cfg) => behave(ctx, input as { n: number }, cfg as z.infer<typeof config>, d.type === "rt.effect") });
  }
  return { defs, impls };
}
