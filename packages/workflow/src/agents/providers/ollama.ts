import { ProviderError, type ChatMessage, type ChatRequest, type ChatResponse, type ModelProvider, type ProviderHealth, type ToolCallRequest } from "../provider";
import { asNumber, callJson, defaultFetch, isRecord, type FetchLike } from "./http";

/**
 * A local model runtime speaking the Ollama HTTP API (default http://127.0.0.1:11434). Optional: when nothing listens there the provider
 * reports itself unavailable and agents fail with a clear reason, while everything else in SialTrace keeps working. llama.cpp's server and
 * LM Studio speak the OpenAI-compatible dialect instead; point the `openai_compat` provider at them.
 */
export class OllamaProvider implements ModelProvider {
  readonly id = "local";
  readonly kind = "local" as const;
  readonly label = "Local model (Ollama)";
  readonly capabilities = { tools: true, structuredOutput: true };
  private readonly base: string;
  constructor(baseUrl: string, private readonly fetchImpl: FetchLike = defaultFetch) { this.base = baseUrl.replace(/\/+$/, ""); }

  async health(signal?: AbortSignal): Promise<ProviderHealth> {
    const t0 = Date.now();
    try {
      const j = await callJson(this.fetchImpl, `${this.base}/api/tags`, { method: "GET", timeoutMs: 4_000, signal });
      const models = isRecord(j) && Array.isArray(j.models) ? j.models.map((m) => (isRecord(m) && typeof m.name === "string" ? m.name : "")).filter(Boolean) : [];
      return { ok: true, latencyMs: Date.now() - t0, models };
    } catch (e) {
      const pe = e instanceof ProviderError ? e : new ProviderError("unavailable", "The local model runtime could not be reached");
      return { ok: false, latencyMs: Date.now() - t0, models: [], error: { kind: pe.kind, message: pe.message } };
    }
  }

  async chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse> {
    const body = {
      model: req.model, stream: false,
      messages: req.messages.map(toOllamaMessage),
      ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
      // Servers refuse a JSON-only reply combined with tools. The runner validates the final answer itself, so when tools are offered the schema is left out.
      ...(req.responseSchema && !req.tools?.length ? { format: req.responseSchema } : {}),
      options: { ...(req.temperature !== undefined ? { temperature: req.temperature } : {}), ...(req.maxOutputTokens ? { num_predict: req.maxOutputTokens } : {}) },
    };
    const j = await callJson(this.fetchImpl, `${this.base}/api/chat`, { body, timeoutMs: req.timeoutMs, signal });
    if (!isRecord(j) || !isRecord(j.message)) throw new ProviderError("bad_response", "The local model sent an answer in an unknown shape", false);
    const m = j.message;
    const calls: ToolCallRequest[] = Array.isArray(m.tool_calls) ? m.tool_calls.flatMap((c, i) => {
      const f = isRecord(c) && isRecord(c.function) ? c.function : null;
      return f && typeof f.name === "string" ? [{ id: `call_${i + 1}`, name: f.name, arguments: f.arguments ?? {} }] : [];
    }) : [];
    return {
      content: typeof m.content === "string" ? m.content : "", toolCalls: calls,
      finishReason: calls.length ? "tool_calls" : j.done_reason === "length" ? "length" : "stop",
      usage: { inputTokens: asNumber(j.prompt_eval_count), outputTokens: asNumber(j.eval_count) }, model: typeof j.model === "string" ? j.model : req.model,
    };
  }
}

function toOllamaMessage(m: ChatMessage) {
  if (m.role === "tool") return { role: "tool", content: m.content, ...(m.name ? { tool_name: m.name } : {}) };
  if (m.role === "assistant" && m.toolCalls?.length) return { role: "assistant", content: m.content, tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) };
  return { role: m.role, content: m.content };
}
