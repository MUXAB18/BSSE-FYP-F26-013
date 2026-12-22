import { ProviderError, type ChatMessage, type ChatRequest, type ChatResponse, type ModelProvider, type ProviderHealth, type ToolCallRequest } from "../provider";
import { asNumber, callJson, defaultFetch, isRecord, type FetchLike } from "./http";

/** Anthropic's Messages API. No native schema-constrained output, so the runner asks for JSON in the prompt and validates the reply. */
export class AnthropicProvider implements ModelProvider {
  readonly id = "anthropic";
  readonly kind = "external" as const;
  readonly label = "Anthropic API";
  readonly capabilities = { tools: true, structuredOutput: false };
  private readonly base: string;
  constructor(private readonly apiKey: string, baseUrl = "https://api.anthropic.com/v1", private readonly fetchImpl: FetchLike = defaultFetch) { this.base = baseUrl.replace(/\/+$/, ""); }
  private headers(): Record<string, string> { return { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" }; }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const t0 = Date.now();
    try {
      const j = await callJson(this.fetchImpl, `${this.base}/models?limit=100`, { method: "GET", headers: this.headers(), timeoutMs: 5_000, signal });
      const models = isRecord(j) && Array.isArray(j.data) ? j.data.map((m) => (isRecord(m) && typeof m.id === "string" ? m.id : "")).filter(Boolean) : [];
      return { ok: true, latencyMs: Date.now() - t0, models };
    } catch (e) {
      const pe = e instanceof ProviderError ? e : new ProviderError("unavailable", "The Anthropic API could not be reached");
      return { ok: false, latencyMs: Date.now() - t0, models: [], error: { kind: pe.kind, message: pe.message } };
    }
  }

  async chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const system = req.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const body = {
      model: req.model, max_tokens: req.maxOutputTokens ?? 2048, ...(system ? { system } : {}),
      messages: toAnthropicMessages(req.messages.filter((m) => m.role !== "system")),
      ...(req.tools?.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    };
    const j = await callJson(this.fetchImpl, `${this.base}/messages`, { body, headers: this.headers(), timeoutMs: req.timeoutMs, signal });
    if (!isRecord(j) || !Array.isArray(j.content)) throw new ProviderError("bad_response", "The Anthropic API sent an answer in an unknown shape", false);
    let content = ""; const calls: ToolCallRequest[] = [];
    for (const b of j.content) {
      if (!isRecord(b)) continue;
      if (b.type === "text" && typeof b.text === "string") content += b.text;
      if (b.type === "tool_use" && typeof b.name === "string") calls.push({ id: typeof b.id === "string" ? b.id : `call_${calls.length + 1}`, name: b.name, arguments: b.input ?? {} });
    }
    const usage = isRecord(j.usage) ? j.usage : {};
    return {
      content, toolCalls: calls, finishReason: calls.length ? "tool_calls" : j.stop_reason === "max_tokens" ? "length" : "stop",
      usage: { inputTokens: asNumber(usage.input_tokens), outputTokens: asNumber(usage.output_tokens) }, model: typeof j.model === "string" ? j.model : req.model,
    };
  }
}

/** Anthropic wants alternating user/assistant turns, with tool results as blocks of a user turn. */
function toAnthropicMessages(ms: ChatMessage[]) {
  const out: { role: "user" | "assistant"; content: unknown }[] = [];
  const push = (role: "user" | "assistant", blocks: unknown[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role && Array.isArray(last.content)) (last.content as unknown[]).push(...blocks); else out.push({ role, content: [...blocks] });
  };
  for (const m of ms) {
    if (m.role === "tool") push("user", [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content }]);
    else if (m.role === "assistant") push("assistant", [...(m.content ? [{ type: "text", text: m.content }] : []), ...(m.toolCalls ?? []).map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.arguments ?? {} }))]);
    else push("user", [{ type: "text", text: m.content }]);
  }
  return out;
}
