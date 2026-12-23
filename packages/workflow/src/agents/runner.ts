import type { z } from "zod";
import type { BusinessPorts } from "../connectors/types";
import { MAX_REPEATED_CALLS, MAX_TOOL_VIOLATIONS, type AgentDefinition } from "./definition";
import type { EffectiveAgent } from "./effective";
import { numbersOf, ungroundedNumbers } from "./grounding";
import { byteLength, canonical, summarize, zodToJsonSchema } from "./json";
import { buildSystemPrompt, buildTaskMessage, extractJson, repairMessage, safeJson } from "./prompt";
import { containsSecret, redact } from "../redact";
import { ProviderError, type ChatMessage, type ChatResponse, type ModelProvider, type ToolCallRequest, type ToolSpec } from "./provider";
import { omitKeys, projectBySchema, ToolFailure, wireName, type AgentTool, type ToolRegistry } from "./tools";

export type RunErrorKind =
  | "invalid_input" | "permission_denied" | "no_model"
  | "provider_unavailable" | "provider_timeout" | "provider_auth" | "provider_error"
  | "invalid_output" | "ungrounded_output" | "unsafe_output"
  | "tool_limit" | "model_call_limit" | "loop_detected" | "unauthorized_tool"
  | "timeout" | "cancelled";

export interface StepRecord { seq: number; kind: "model" | "tool" | "validation" | "system"; name: string; status: "ok" | "error" | "denied"; durationMs: number; detail: Record<string, unknown> }
export interface RunTask { runId: string; orgId: string; actorUserId: string; input: unknown; now: Date }
export interface RunUsage { modelCalls: number; toolCalls: number; deniedTools: number; repairs: number; inputTokens: number; outputTokens: number; durationMs: number }
export interface RunOutcome {
  status: "succeeded" | "failed" | "cancelled" | "timed_out";
  result?: unknown;
  error?: { kind: RunErrorKind; message: string };
  usage: RunUsage;
  /** Tools the definition grants that were not offered because the person it runs as may not use them. */
  withheldTools: { tool: string; reason: string }[];
}

export interface RunDeps {
  provider: ModelProvider | undefined;
  tools: ToolRegistry;
  ports: BusinessPorts;
  /** What the person the run is for may do right now. Asked at the start and before every tool call, so a role change takes effect mid-run. */
  permissions(orgId: string, userId: string): Promise<ReadonlySet<string>>;
  onStep?(s: StepRecord): void | Promise<void>;
  /** True once someone asked to stop the run. */
  isCancelled?(): boolean | Promise<boolean>;
  /** Aborted by the host to stop the run now (shutdown, cancel). */
  signal?: AbortSignal;
}

class Stop extends Error { constructor(readonly kind: RunErrorKind, message: string, readonly status: RunOutcome["status"] = "failed") { super(message); } }
const DEADLINE = Symbol("deadline");

/**
 * Runs one agent to completion (Chunk 12). It is a bounded loop, not a framework: ask the model, run the tools it asks for, ask again,
 * until it answers or a limit is reached. Every limit ends the run with a named reason. There is no tool that starts another agent,
 * so there is nothing to recurse into; calls, steps, time, output size and repeated calls are all counted.
 */
export class AgentRunner {
  constructor(private readonly deps: RunDeps) {}

  async run(def: AgentDefinition, eff: EffectiveAgent, task: RunTask): Promise<RunOutcome> {
    const t0 = Date.now();
    const usage: RunUsage = { modelCalls: 0, toolCalls: 0, deniedTools: 0, repairs: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 };
    const withheld: RunOutcome["withheldTools"] = [];
    const ctl = new AbortController();
    const deadline = setTimeout(() => ctl.abort(DEADLINE), eff.limits.maxExecutionMs);
    const onExternal = () => ctl.abort(this.deps.signal?.reason ?? "cancelled");
    if (this.deps.signal?.aborted) onExternal(); else this.deps.signal?.addEventListener("abort", onExternal, { once: true });
    let seq = 0;
    const record = async (kind: StepRecord["kind"], name: string, status: StepRecord["status"], started: number, detail: Record<string, unknown>) => {
      try { await this.deps.onStep?.({ seq: ++seq, kind, name, status, durationMs: Date.now() - started, detail }); } catch { /* recording must not decide the run */ }
    };
    try {
      const result = await this.loop(def, eff, task, ctl, t0 + eff.limits.maxExecutionMs, usage, withheld, record);
      return { status: "succeeded", result, usage: { ...usage, durationMs: Date.now() - t0 }, withheldTools: withheld };
    } catch (e) {
      const stop = this.classify(e, ctl);
      await record("system", "stopped", "error", Date.now(), { kind: stop.kind, message: stop.message });
      return { status: stop.status, error: { kind: stop.kind, message: stop.message }, usage: { ...usage, durationMs: Date.now() - t0 }, withheldTools: withheld };
    } finally { clearTimeout(deadline); this.deps.signal?.removeEventListener("abort", onExternal); }
  }

  private classify(e: unknown, ctl: AbortController): Stop {
    if (e instanceof Stop) return e;
    if (ctl.signal.aborted) return ctl.signal.reason === DEADLINE ? new Stop("timeout", "The agent ran out of time", "timed_out") : new Stop("cancelled", "The run was cancelled", "cancelled");
    if (e instanceof ProviderError) return fromProviderError(e);
    return new Stop("provider_error", "The agent stopped because of an internal error");
  }

  private async loop(def: AgentDefinition, eff: EffectiveAgent, task: RunTask, ctl: AbortController, deadlineAt: number, usage: RunUsage, withheld: RunOutcome["withheldTools"],
    record: (kind: StepRecord["kind"], name: string, status: StepRecord["status"], started: number, detail: Record<string, unknown>) => Promise<void>): Promise<unknown> {
    const { deps } = this;
    const alive = async () => {
      if (ctl.signal.aborted) throw this.classify(null, ctl);
      if (await deps.isCancelled?.()) throw new Stop("cancelled", "The run was cancelled", "cancelled");
    };

    // 1. The task input: valid, and not enormous.
    let started = Date.now();
    if (byteLength(task.input) > eff.limits.maxInputBytes) { await record("validation", "input", "error", started, { reason: "too large" }); throw new Stop("invalid_input", `The input is larger than the ${eff.limits.maxInputBytes} byte limit`); }
    const input = def.input.safeParse(task.input);
    if (!input.success) { await record("validation", "input", "error", started, { issues: issuesOf(input.error) }); throw new Stop("invalid_input", `The input is not valid: ${issuesOf(input.error)}`); }
    await record("validation", "input", "ok", started, {});

    // 2. A model. No provider is a normal state (nothing configured, or switched off): say so plainly.
    const provider = deps.provider;
    if (!provider || !eff.model) throw new Stop("no_model", !provider ? "No model is connected for this agent. Connect a local model or an API key, then choose a model for the agent." : "No model is chosen for this agent");

    // 3. Which tools this person may use, right now.
    const perms = await deps.permissions(task.orgId, task.actorUserId);
    if (!perms.size) throw new Stop("permission_denied", "The person this run is for is no longer an active member of the company");
    const offered = new Map<string, { tool: AgentTool; omit: Set<string> }>();
    for (const g of eff.tools) {
      const tool = deps.tools.get(g.tool);
      if (!tool) { withheld.push({ tool: g.tool, reason: "not installed" }); continue; }
      if (tool.permission && !perms.has(tool.permission)) { withheld.push({ tool: g.tool, reason: `needs ${tool.permission}` }); continue; }
      offered.set(wireName(g.tool), { tool, omit: new Set(g.omit ?? []) });
    }
    // An agent whose data tools are all withheld has nothing to look at: stop with a clear reason instead of letting a model answer from nothing.
    const needsData = eff.tools.some((g) => !!deps.tools.get(g.tool)?.permission);
    if (needsData && ![...offered.values()].some((o) => o.tool.permission)) throw new Stop("permission_denied", `The person this run is for can no longer see the data this agent works with (${[...new Set(withheld.map((w) => w.reason.replace("needs ", "")))].join(", ")})`);
    const specs: ToolSpec[] = [...offered.entries()].map(([name, { tool }]) => ({ name, description: tool.description, parameters: tool.parameters }));
    const native = provider.capabilities.tools;
    const prompted = specs.length && !native ? { specs } : null;
    const outputSchema = zodToJsonSchema(def.output);

    const messages: ChatMessage[] = [
      { role: "system", content: buildSystemPrompt(def, eff, outputSchema, prompted, provider.capabilities.structuredOutput) },
      { role: "user", content: buildTaskMessage(input.data) },
    ];
    const known = numbersOf(input.data);
    const exempt = new Set(def.numberExemptKeys);
    const seen = new Map<string, { count: number; content: string }>();
    let violations = 0, repairNext: string | null = null, providerRetries = 0, sawTools = false;

    // 4. The loop.
    for (;;) {
      await alive();
      if (usage.modelCalls >= eff.limits.maxModelCalls) throw new Stop("model_call_limit", `The agent did not finish within ${eff.limits.maxModelCalls} model calls`);
      started = Date.now();
      usage.modelCalls++;
      const repairing = repairNext !== null;
      let res: ChatResponse;
      try {
        res = await provider.chat({
          model: eff.model, messages,
          ...(specs.length && native && (!repairing || sawTools) ? { tools: specs } : {}),
          ...(repairing && provider.capabilities.structuredOutput ? { responseSchema: outputSchema } : {}),
          temperature: eff.temperature, maxOutputTokens: eff.maxOutputTokens, timeoutMs: Math.max(1, Math.min(eff.timeoutMs, deadlineAt - Date.now())),
        }, ctl.signal);
      } catch (e) {
        const pe = e instanceof ProviderError ? e : new ProviderError("unavailable", "The model call failed");
        await record("model", eff.model, "error", started, { error: pe.kind, message: String(redact(pe.message)) });
        if (ctl.signal.aborted) throw this.classify(e, ctl);
        if (pe.retryable && pe.kind !== "timeout" && providerRetries < 1) { providerRetries++; await sleep(250, ctl.signal); continue; }
        throw fromProviderError(pe);
      }
      repairNext = null;
      usage.inputTokens += res.usage.inputTokens; usage.outputTokens += res.usage.outputTokens;
      await record("model", res.model || eff.model, "ok", started, { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens, finishReason: res.finishReason, toolCalls: res.toolCalls.map((c) => c.name), content: summarize(res.content, 600) });

      // 4a. Tool requests (native, or the JSON protocol of a model without tool calling).
      let calls: ToolCallRequest[] = res.toolCalls;
      let promptedFinal: unknown | undefined;
      if (!calls.length && prompted) {
        const j = extractJson(res.content);
        if (j.ok && isObj(j.value) && j.value.action === "tool" && typeof j.value.tool === "string") calls = [{ id: `call_${usage.modelCalls}`, name: j.value.tool, arguments: j.value.arguments ?? {} }];
        else if (j.ok && isObj(j.value) && j.value.action === "final") promptedFinal = j.value.result;
      }
      if (calls.length) {
        sawTools = true;
        messages.push({ role: "assistant", content: res.content, ...(native ? { toolCalls: calls } : {}) });
        for (const call of calls) {
          await alive();
          const outcome = await this.callTool(call, offered, eff, task, ctl, usage, seen, known, perms, record);
          if (outcome.violation && ++violations > MAX_TOOL_VIOLATIONS) throw new Stop("unauthorized_tool", `The agent kept asking for tools it may not use (${call.name})`);
          messages.push(native ? { role: "tool", content: outcome.content, toolCallId: call.id, name: call.name } : { role: "user", content: `TOOL RESULT for ${call.name}:\n${outcome.content}` });
        }
        continue;
      }

      // 4b. An answer: parse, validate, check the numbers.
      started = Date.now();
      let candidate: unknown; let problem: string | null = null; let kind: RunErrorKind = "invalid_output";
      if (promptedFinal !== undefined) candidate = promptedFinal;
      else { const j = extractJson(res.content); if (j.ok) candidate = isObj(j.value) && j.value.action === "final" && "result" in j.value ? j.value.result : j.value; else problem = j.error; }
      let parsed: z.ZodSafeParseResult<unknown> | null = null;
      if (problem === null) { parsed = def.output.safeParse(candidate); if (!parsed.success) problem = issuesOf(parsed.error); }
      if (problem === null && parsed?.success && containsSecret(parsed.data)) { await record("validation", "output", "error", started, { problem: "credential-like text" }); throw new Stop("unsafe_output", "The agent's answer contained what looks like a credential, so it was discarded"); }
      if (problem === null && parsed?.success) {
        const bad = ungroundedNumbers(parsed.data, known, exempt);
        if (bad.length) { kind = "ungrounded_output"; problem = `These numbers are not in the task input or any tool result, so you may not state them: ${bad.slice(0, 6).map((b) => `${b.value}${b.path ? ` (in ${b.path})` : ""}`).join(", ")}. Quote a value you were given, or say it is unknown.`; }
      }
      // What a model writes must never carry a credential, whatever the input said or whoever asked for it. Not repaired: the run stops.
      if (problem === null && parsed?.success) { await record("validation", "output", "ok", started, {}); return parsed.data; }
      await record("validation", "output", "error", started, { problem: problem!.slice(0, 600) });
      if (usage.repairs >= eff.limits.maxRepairs) throw new Stop(kind, kind === "ungrounded_output" ? "The agent's answer contained numbers it was not given" : "The agent's answer did not match the required format");
      usage.repairs++;
      messages.push({ role: "assistant", content: res.content });
      repairNext = repairMessage(problem!, res.finishReason === "length");
      messages.push({ role: "user", content: repairNext });
    }
  }

  private async callTool(call: ToolCallRequest, offered: Map<string, { tool: AgentTool; omit: Set<string> }>, eff: EffectiveAgent, task: RunTask, ctl: AbortController, usage: RunUsage,
    seen: Map<string, { count: number; content: string }>, known: Set<string>, _perms: ReadonlySet<string>,
    record: (kind: StepRecord["kind"], name: string, status: StepRecord["status"], started: number, detail: Record<string, unknown>) => Promise<void>): Promise<{ content: string; violation: boolean }> {
    const started = Date.now();
    if (++usage.toolCalls > eff.limits.maxToolCalls) {
      await record("tool", call.name, "denied", started, { reason: "tool limit" });
      throw new Stop("tool_limit", `The agent asked for more than ${eff.limits.maxToolCalls} tool calls`);
    }
    const fail = async (status: "error" | "denied", message: string, detail: Record<string, unknown> = {}, violation = false) => {
      if (status === "denied") usage.deniedTools++;
      await record("tool", call.name, status, started, { message, ...detail });
      return { content: safeJson({ error: message }), violation };
    };
    const entry = offered.get(call.name);
    if (!entry) return fail("denied", `The tool "${call.name}" is not available to you. Use only the tools you were given.`, { arguments: summarize(call.arguments, 500) }, true);
    const { tool, omit } = entry;

    // Same call again: answered from the first result once, then the run is stopped.
    const sig = `${call.name}:${canonical(call.arguments)}`;
    const prior = seen.get(sig);
    if (prior) {
      prior.count++;
      if (prior.count > MAX_REPEATED_CALLS) throw new Stop("loop_detected", `The agent kept repeating the same tool call (${call.name})`);
      await record("tool", call.name, "ok", started, { repeated: true, arguments: summarize(call.arguments, 500) });
      return { content: prior.content, violation: false };
    }

    // Authorization again, at the moment of use.
    const nowPerms = await this.deps.permissions(task.orgId, task.actorUserId);
    if (tool.permission && !nowPerms.has(tool.permission)) return fail("denied", `You may not use ${call.name} now`, { needs: tool.permission }, true);

    const parsed = tool.parse(call.arguments);
    if (!parsed.ok) return fail("error", `Bad arguments for ${call.name}: ${parsed.error}`, { arguments: summarize(call.arguments, 500) });

    let raw: unknown;
    const toolCtl = new AbortController();
    const kill = () => toolCtl.abort();
    ctl.signal.addEventListener("abort", kill, { once: true });
    const timer = setTimeout(kill, Math.min(tool.timeoutMs, eff.limits.maxExecutionMs));
    try {
      raw = await Promise.race([
        tool.run({ orgId: task.orgId, actorUserId: task.actorUserId, args: parsed.value, now: task.now, signal: toolCtl.signal, ports: this.deps.ports }),
        new Promise<never>((_, reject) => toolCtl.signal.addEventListener("abort", () => reject(new ToolFailure(ctl.signal.aborted ? "The run was stopped" : `${call.name} took too long`)), { once: true })),
      ]);
    } catch (e) {
      if (ctl.signal.aborted) throw this.classify(e, ctl);
      return fail("error", e instanceof ToolFailure ? e.message : `${call.name} failed`, { arguments: summarize(parsed.value, 500), ...(e instanceof ToolFailure ? {} : { cause: String(redact(String((e as Error)?.message ?? e).slice(0, 200))) }) });
    } finally { clearTimeout(timer); ctl.signal.removeEventListener("abort", kill); }

    // Only what the tool promised, minus what this agent must not see, and not too much of it.
    const projected = projectBySchema(tool.output, raw);
    if (!projected.ok) return fail("error", `${call.name} returned data in an unexpected shape`, { problem: projected.error });
    const visible = omitKeys(projected.value, omit);
    let content = safeJson(visible);
    if (byteLength(content) > eff.limits.maxToolResultBytes) {
      content = safeJson({ truncated: true, note: "The result was too large and was cut. Ask for something narrower.", preview: content.slice(0, Math.max(200, eff.limits.maxToolResultBytes - 300)) });
    }
    seen.set(sig, { count: 1, content });
    for (const n of numbersOf(JSON.parse(content))) known.add(n);
    await record("tool", call.name, "ok", started, { arguments: summarize(parsed.value, 500), result: summarize(visible, 1_500), bytes: byteLength(content) });
    return { content, violation: false };
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const issuesOf = (e: z.ZodError) => e.issues.slice(0, 8).map((i) => `${i.path.join(".") || "answer"}: ${i.message}`).join("; ");
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true }); });

export function fromProviderError(e: ProviderError): Stop {
  switch (e.kind) {
    case "unavailable": return new Stop("provider_unavailable", "The model is not reachable right now. If you use a local model, check that it is running.");
    case "timeout": return new Stop("provider_timeout", "The model took too long to answer");
    case "auth": return new Stop("provider_auth", "The model provider refused the credentials. Ask an administrator to check the key.");
    case "model_missing": return new Stop("no_model", `The chosen model is not available on the provider${e.message.includes(":") ? `: ${e.message.split(":").slice(1).join(":").trim()}` : ""}`);
    case "rate_limited": return new Stop("provider_error", "The model provider is rate limiting requests");
    case "aborted": return new Stop("cancelled", "The run was cancelled", "cancelled");
    default: return new Stop("provider_error", "The model sent an answer the system could not use");
  }
}
