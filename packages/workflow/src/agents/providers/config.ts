import type { ModelProvider } from "../provider";
import { ProviderRegistry } from "../provider";
import { AnthropicProvider } from "./anthropic";
import type { FetchLike } from "./http";
import { FallbackProvider } from "./fallback";
import { OllamaProvider } from "./ollama";
import { OpenAiCompatProvider } from "./openai-compat";

/** A provider as configured by the operator, without secrets. The API lists these; the worker builds real providers from them. */
export interface ProviderSettings { id: "local" | "openai_compat" | "anthropic"; kind: "local" | "external"; label: string; baseUrl?: string; defaultModel?: string; hasKey: boolean }

const url = (name: string, v: string) => {
  let u: URL;
  try { u = new URL(v); } catch { throw new Error(`${name} is not a valid URL`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`${name} must be an http(s) URL`);
  if (u.username || u.password) throw new Error(`${name} must not contain a username or password; use the key setting`);
  return v.replace(/\/+$/, "");
};

/**
 * Providers come from the server's environment, never from a company's own settings: a company picks among the providers the operator
 * switched on, but cannot point the server at an address of its choosing or see a key.
 *
 *   AI_ENABLED=off          switch every provider off (agents then say "no model is configured")
 *   AI_LOCAL=1              a local Ollama runtime at AI_LOCAL_URL (default http://127.0.0.1:11434); AI_LOCAL_MODEL is its default model
 *   AI_OPENAI_URL + AI_OPENAI_KEY   an OpenAI-compatible API (a key alone means api.openai.com; a URL alone means a local server); AI_OPENAI_MODEL
 *   AI_ANTHROPIC_KEY        the Anthropic API; AI_ANTHROPIC_MODEL
 *   AI_DEFAULT_PROVIDER     which provider agents use when their configuration names none
 */
export function providerSettingsFromEnv(env: Record<string, string | undefined> = process.env): { providers: ProviderSettings[]; defaultId?: string; fallbackId?: string } {
  const out: ProviderSettings[] = [];
  if ((env.AI_ENABLED ?? "on").toLowerCase() === "off") return { providers: out };
  const on = (v?: string) => !!v && !["0", "off", "false", "no"].includes(v.toLowerCase());
  if (on(env.AI_LOCAL) || env.AI_LOCAL_URL) out.push({ id: "local", kind: "local", label: "Local model (Ollama)", baseUrl: url("AI_LOCAL_URL", env.AI_LOCAL_URL || "http://127.0.0.1:11434"), defaultModel: env.AI_LOCAL_MODEL || undefined, hasKey: false });
  if (env.AI_OPENAI_URL || env.AI_OPENAI_KEY) {
    const local = !!env.AI_OPENAI_URL && !env.AI_OPENAI_KEY;
    out.push({ id: "openai_compat", kind: local ? "local" : "external", label: local ? "Local OpenAI-compatible server" : "OpenAI-compatible API", baseUrl: url("AI_OPENAI_URL", env.AI_OPENAI_URL || "https://api.openai.com/v1"), defaultModel: env.AI_OPENAI_MODEL || undefined, hasKey: !!env.AI_OPENAI_KEY });
  }
  if (env.AI_ANTHROPIC_KEY) out.push({ id: "anthropic", kind: "external", label: "Anthropic API", baseUrl: url("AI_ANTHROPIC_URL", env.AI_ANTHROPIC_URL || "https://api.anthropic.com/v1"), defaultModel: env.AI_ANTHROPIC_MODEL || undefined, hasKey: true });
  const def = env.AI_DEFAULT_PROVIDER;
  if (def && !out.some((p) => p.id === def)) throw new Error(`AI_DEFAULT_PROVIDER names "${def}", which is not switched on`);
  // A backup for the default provider: used when the default is down, too slow or out of its model. It must be another provider that is switched on.
  const fb = env.AI_FALLBACK_PROVIDER?.trim();
  if (fb) {
    if (!out.some((p) => p.id === fb)) throw new Error(`AI_FALLBACK_PROVIDER names "${fb}", which is not switched on`);
    if (fb === (def || out[0]?.id)) throw new Error("AI_FALLBACK_PROVIDER must be a different provider from the default one");
  }
  return { providers: out, defaultId: def || undefined, fallbackId: fb || undefined };
}

/** Builds the real providers (worker process only: this is where keys are read). */
export function createProviders(env: Record<string, string | undefined> = process.env, fetchImpl?: FetchLike): ProviderRegistry {
  const { providers, defaultId, fallbackId } = providerSettingsFromEnv(env);
  const built: ModelProvider[] = providers.map((s) => {
    if (s.id === "local") return new OllamaProvider(s.baseUrl!, fetchImpl);
    if (s.id === "openai_compat") return new OpenAiCompatProvider(s.baseUrl!, env.AI_OPENAI_KEY || undefined, { kind: s.kind, label: s.label, fetchImpl, nativeTools: !["0", "off", "false", "no"].includes((env.AI_OPENAI_TOOLS ?? "on").toLowerCase()) });
    return new AnthropicProvider(env.AI_ANTHROPIC_KEY!, s.baseUrl, fetchImpl);
  });
  // With a backup named, the default provider is wrapped: the same id, so agents set to it need no change.
  if (fallbackId) {
    const mainId = defaultId ?? providers[0]!.id;
    const bi = providers.findIndex((p) => p.id === fallbackId), mi = providers.findIndex((p) => p.id === mainId);
    const n = (v: string | undefined, d: number) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : d; };
    built[mi] = new FallbackProvider(built[mi]!, built[bi]!, {
      backupModel: providers[bi]!.defaultModel ?? "",
      primaryTimeoutMs: n(env.AI_FALLBACK_AFTER_MS, 20_000), cooldownMs: n(env.AI_FALLBACK_COOLDOWN_MS, 300_000),
      onFallback: (i) => console.warn(`AI backup in use: "${i.from}" ${i.reason}; sending to "${i.to}" and leaving "${i.from}" alone for ${Math.round(i.cooldownMs / 1000)}s`),
    });
  }
  return new ProviderRegistry(built, defaultId);
}
