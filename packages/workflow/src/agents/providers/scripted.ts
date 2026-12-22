import { ProviderError, type ChatRequest, type ChatResponse, type ModelProvider, type ProviderCapabilities, type ProviderHealth } from "../provider";

/** What a scripted step may do: answer, or fail the way a real provider fails. */
export type ScriptResult = (Partial<Omit<ChatResponse, "toolCalls">> & { toolCalls?: { name: string; arguments: unknown; id?: string }[] }) | Error;
export type ScriptStep = ScriptResult | ((req: ChatRequest, n: number) => ScriptResult | Promise<ScriptResult>);

/**
 * A model that follows a script. For tests and for running the framework with no model at all: no network, no cost, deterministic.
 * Records every request so a test can check what the runner sent (which tools, which messages, whether a schema was attached).
 */
export class ScriptedProvider implements ModelProvider {
  readonly kind = "test" as const;
  readonly requests: ChatRequest[] = [];
  private n = 0;
  healthy = true;
  constructor(private readonly script: ScriptStep[] | ((req: ChatRequest, n: number) => ScriptResult | Promise<ScriptResult>), readonly capabilities: ProviderCapabilities = { tools: true, structuredOutput: true }, readonly id = "scripted", readonly label = "Scripted test model", private readonly delayMs = 0) {}

  async health(): Promise<ProviderHealth> {
    return this.healthy ? { ok: true, latencyMs: 1, models: ["scripted-1"] } : { ok: false, latencyMs: 1, models: [], error: { kind: "unavailable", message: "The scripted model is switched off" } };
  }

  async chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    this.requests.push(structuredClone(req));
    const i = this.n++;
    if (this.delayMs) await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, this.delayMs);
      signal?.addEventListener("abort", () => { clearTimeout(t); reject(new ProviderError("aborted", "The call was cancelled", false)); }, { once: true });
    });
    if (signal?.aborted) throw new ProviderError("aborted", "The call was cancelled", false);
    const pick: ScriptStep = typeof this.script === "function" ? this.script : this.script[Math.min(i, this.script.length - 1)]!;
    const step = await Promise.resolve(typeof pick === "function" ? pick(req, i) : pick);
    if (step instanceof Error) throw step;
    const calls = (step.toolCalls ?? []).map((c, k) => ({ id: c.id ?? `call_${i}_${k}`, name: c.name, arguments: c.arguments }));
    return { content: step.content ?? "", toolCalls: calls, finishReason: step.finishReason ?? (calls.length ? "tool_calls" : "stop"), usage: step.usage ?? { inputTokens: 10, outputTokens: 5 }, model: step.model ?? "scripted-1" };
  }
}
