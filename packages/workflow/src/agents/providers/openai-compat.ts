import { ProviderError, type ChatMessage, type ChatRequest, type ChatResponse, type ModelProvider, type ProviderHealth, type ToolCallRequest } from "../provider";
import { asNumber, callJson, defaultFetch, isRecord, type FetchLike } from "./http";
import { allowNullOptionals, dropNullOptionals } from "./nullable";

/**
 * Any server that speaks the OpenAI chat-completions dialect: OpenAI itself, or a local server such as llama.cpp, vLLM or LM Studio.
 * The key is optional (local servers rarely need one) and is only ever sent in the Authorization header, never logged or stored.
 */
export class OpenAiCompatProvider implements ModelProvider {
  readonly id = "openai_compat";
  readonly kind: "local" | "external";
  readonly label: string;
  readonly capabilities: { tools: boolean; structuredOutput: boolean };
  private readonly base: string;
  constructor(baseUrl: string, private readonly apiKey?: string, opts: { kind?: "local" | "external"; label?: string; fetchImpl?: FetchLike; /** false: the agent runner uses its own JSON tool protocol and validates calls itself, instead of the server's native (and strict) tool calling. */ nativeTools?: boolean } = {}) {
    this.capabilities = { tools: opts.nativeTools ?? true, structuredOutput: true };
    this.base = baseUrl.replace(/\/+$/, ""); this.kind = opts.kind ?? "external"; this.label = opts.label ?? "OpenAI-compatible API"; this.fetchImpl = opts.fetchImpl ?? defaultFetch;
  }
  private readonly fetchImpl: FetchLike;
  private headers(): Record<string, string> { return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}; }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const t0 = Date.now();
    try {
      const j = await callJson(this.fetchImpl, `${this.base}/models`, { method: "GET", headers: this.headers(), timeoutMs: 5_000, signal });
      const models = isRecord(j) && Array.isArray(j.data) ? j.data.map((m) => (isRecord(m) && typeof m.id === "string" ? m.id : "")).filter(Boolean) : [];
      return { ok: true, latencyMs: Date.now() - t0, models };
    } catch (e) {
      const pe = e instanceof ProviderError ? e : new ProviderError("unavailable", "The model API could not be reached");
      return { ok: false, latencyMs: Date.now() - t0, models: [], error: { kind: pe.kind, message: pe.message } };
    }
  }

  async chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const body = {
      model: req.model, messages: req.messages.map(toOpenAiMessage),
      ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: allowNullOptionals(t.parameters) } })), tool_choice: "auto" } : {}),
      ...(req.responseSchema && !req.tools?.length ? { response_format: { type: "json_schema", json_schema: { name: "result", schema: req.responseSchema } } } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}), ...(req.maxOutputTokens ? { max_tokens: req.maxOutputTokens } : {}),
    };
    const j = await callJson(this.fetchImpl, `${this.base}/chat/completions`, { body, headers: this.headers(), timeoutMs: req.timeoutMs, signal });
    const choice = isRecord(j) && Array.isArray(j.choices) ? j.choices[0] : undefined;
    if (!isRecord(choice) || !isRecord(choice.message)) throw new ProviderError("bad_response", "The model API sent an answer in an unknown shape", false);
    const m = choice.message;
    const calls: ToolCallRequest[] = Array.isArray(m.tool_calls) ? m.tool_calls.flatMap((c) => {
      const f = isRecord(c) && isRecord(c.function) ? c.function : null;
      if (!f || typeof f.name !== "string") return [];
      let args: unknown = {};
      if (typeof f.arguments === "string" && f.arguments.trim()) { try { args = JSON.parse(f.arguments); } catch { args = { __unparsable: true }; } } else if (isRecord(f.arguments)) args = f.arguments;
      return [{ id: typeof (c as { id?: unknown }).id === "string" ? (c as { id: string }).id : `call_${f.name}`, name: f.name, arguments: dropNullOptionals(args, req.tools?.find((t) => t.name === f.name)?.parameters) }];
    }) : [];
    const usage = isRecord(j) && isRecord(j.usage) ? j.usage : {};
    return {
      content: typeof m.content === "string" ? m.content : "", toolCalls: calls,
      finishReason: calls.length ? "tool_calls" : choice.finish_reason === "length" ? "length" : "stop",
      usage: { inputTokens: asNumber(usage.prompt_tokens), outputTokens: asNumber(usage.completion_tokens) }, model: isRecord(j) && typeof j.model === "string" ? j.model : req.model,
    };
  }
}

function toOpenAiMessage(m: ChatMessage) {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content };
  if (m.role === "assistant" && m.toolCalls?.length) {
    return { role: "assistant", content: m.content || null, tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } })) };
  }
  return { role: m.role, content: m.content };
}
