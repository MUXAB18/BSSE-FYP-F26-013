/**
 * The model provider interface (Chunk 12, docs/AGENTS.md). Everything the agent runner knows about a language model is in this file:
 * it sends a conversation and gets back text and/or tool calls. A provider can be a local runtime, a paid API, or a scripted fake
 * in tests. Nothing else in SialTrace depends on one vendor, and nothing outside the agent framework needs a model at all.
 */

export type JsonSchema = Record<string, unknown>;

export interface ToolCallRequest { id: string; name: string; arguments: unknown }
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Assistant messages: the tools the model asked for. */
  toolCalls?: ToolCallRequest[];
  /** Tool messages: which request this answers, and the tool's name. */
  toolCallId?: string;
  name?: string;
}
export interface ToolSpec { name: string; description: string; parameters: JsonSchema }

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** Offered only to providers that can call tools (capabilities.tools). */
  tools?: ToolSpec[];
  /** Constrains the reply to this shape where the provider can (capabilities.structuredOutput). The runner validates it either way. */
  responseSchema?: JsonSchema;
  temperature?: number;
  maxOutputTokens?: number;
  /** The call is abandoned after this long. */
  timeoutMs: number;
}
export interface ChatResponse {
  content: string;
  toolCalls: ToolCallRequest[];
  finishReason: "stop" | "tool_calls" | "length" | "other";
  usage: { inputTokens: number; outputTokens: number };
  model: string;
}

export interface ProviderCapabilities {
  /** Native tool calling. Without it the runner falls back to a plain-JSON tool protocol in the prompt. */
  tools: boolean;
  /** Schema-constrained output. Without it the runner asks for JSON in the prompt and validates the reply. */
  structuredOutput: boolean;
}

export type ProviderErrorKind =
  | "unavailable"      // cannot be reached: nothing is listening, DNS failed, 5xx
  | "timeout"          // took longer than allowed
  | "auth"             // the key was refused
  | "rate_limited"     // asked to slow down
  | "model_missing"    // the runtime does not have that model
  | "bad_response"     // reached it, but the answer was not usable
  | "aborted";         // we stopped it (cancelled run or deadline)
export class ProviderError extends Error {
  constructor(readonly kind: ProviderErrorKind, message: string, readonly retryable = kind === "unavailable" || kind === "rate_limited" || kind === "timeout") {
    super(message); this.name = "ProviderError";
  }
}

export interface ProviderHealth {
  ok: boolean;
  latencyMs: number;
  /** Models the provider says it can serve (may be empty when it does not list them). */
  models: string[];
  error?: { kind: ProviderErrorKind; message: string };
}

export interface ModelProvider {
  /** Stable id used in agent configuration: "local", "openai_compat", "anthropic". */
  readonly id: string;
  /** "local" runs on hardware the company controls; "external" is a hosted API; "test" is a scripted fake. */
  readonly kind: "local" | "external" | "test";
  readonly label: string;
  readonly capabilities: ProviderCapabilities;
  /** Never throws: a provider that is down answers { ok: false }. */
  health(signal?: AbortSignal): Promise<ProviderHealth>;
  /** Throws ProviderError. Honors `signal` (cancellation) and `req.timeoutMs`. */
  chat(req: ChatRequest, signal?: AbortSignal): Promise<ChatResponse>;
}

export class ProviderRegistry {
  private readonly byId = new Map<string, ModelProvider>();
  constructor(providers: ModelProvider[] = [], readonly defaultId?: string) { for (const p of providers) this.add(p); }
  add(p: ModelProvider) { if (this.byId.has(p.id)) throw new Error(`Provider "${p.id}" is registered twice`); this.byId.set(p.id, p); }
  get(id: string) { return this.byId.get(id); }
  has(id: string) { return this.byId.has(id); }
  list() { return [...this.byId.values()]; }
  /** The provider an agent uses when its configuration names none: the configured default, else the only one, else the local one. */
  defaultProvider(): ModelProvider | undefined {
    if (this.defaultId && this.byId.has(this.defaultId)) return this.byId.get(this.defaultId);
    const all = this.list();
    return all.length === 1 ? all[0] : all.find((p) => p.kind === "local");
  }
}
