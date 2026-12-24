import { describe, expect, it } from "vitest";
import { ProviderError, type ChatRequest, type ChatResponse, type ModelProvider } from "../provider";
import { FallbackProvider } from "./fallback";
import { createProviders, providerSettingsFromEnv } from "./config";

const reply = (model: string): ChatResponse => ({ content: "ok", toolCalls: [], finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1 }, model });
function fake(id: string, kind: ModelProvider["kind"], act: (r: ChatRequest) => ChatResponse | ProviderError) {
  const calls: ChatRequest[] = [];
  const p: ModelProvider = { id, kind, label: id, capabilities: { tools: true, structuredOutput: true },
    async chat(r) { calls.push(r); const x = act(r); if (x instanceof ProviderError) throw x; return x; },
    async health() { return { ok: true, latencyMs: 1, models: [id] }; } };
  return { p, calls };
}
const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({ model: "llama3.1:8b", messages: [{ role: "user", content: "hi" }], timeoutMs: 60_000, ...over });

describe("a backup model for the default one", () => {
  it("uses the main provider while it answers, and never touches the backup", async () => {
    const a = fake("local", "local", () => reply("llama3.1:8b")), b = fake("openai_compat", "external", () => reply("gpt"));
    const f = new FallbackProvider(a.p, b.p, { backupModel: "gpt" });
    expect((await f.chat(req())).model).toBe("llama3.1:8b");
    expect(b.calls).toHaveLength(0);
  });

  it.each(["unavailable", "timeout", "rate_limited", "model_missing"] as const)("falls back when the main one is %s, with the backup's own model name", async (kind) => {
    const a = fake("local", "local", () => new ProviderError(kind, "x")), b = fake("openai_compat", "external", () => reply("gpt"));
    const seen: string[] = [];
    const f = new FallbackProvider(a.p, b.p, { backupModel: "gpt-oss", onFallback: (i) => seen.push(i.reason) });
    const r = await f.chat(req());
    expect(r.model).toBe("gpt");
    expect(b.calls[0]!.model).toBe("gpt-oss");
    expect(seen).toEqual([kind]);
  });

  it("gives the main provider a short slice, not the whole run's time", async () => {
    const a = fake("local", "local", () => reply("m")), b = fake("x", "external", () => reply("b"));
    await new FallbackProvider(a.p, b.p, { backupModel: "b", primaryTimeoutMs: 20_000 }).chat(req({ timeoutMs: 90_000 }));
    expect(a.calls[0]!.timeoutMs).toBe(20_000);
  });

  it("leaves a failed main provider alone for the cooldown, then tries it again", async () => {
    let t = 0, fail = true;
    const a = fake("local", "local", () => (fail ? new ProviderError("timeout", "slow") : reply("main"))), b = fake("x", "external", () => reply("backup"));
    const f = new FallbackProvider(a.p, b.p, { backupModel: "b", cooldownMs: 300_000, now: () => t });
    await f.chat(req());                                   // fails, backup answers
    t = 60_000; await f.chat(req());                       // within the cooldown: main is not tried
    expect(a.calls).toHaveLength(1);
    fail = false; t = 301_000;
    expect((await f.chat(req())).model).toBe("main");      // cooldown over, main is back
    expect(a.calls).toHaveLength(2);
  });

  it("does not fall back on a refused key or a cancelled run", async () => {
    for (const kind of ["auth", "aborted"] as const) {
      const a = fake("local", "local", () => new ProviderError(kind, "x")), b = fake("x", "external", () => reply("b"));
      await expect(new FallbackProvider(a.p, b.p, { backupModel: "b" }).chat(req())).rejects.toMatchObject({ kind });
      expect(b.calls).toHaveLength(0);
    }
    const ctl = new AbortController(), a = fake("local", "local", () => { ctl.abort(); return new ProviderError("timeout", "x"); }), b = fake("x", "external", () => reply("b"));
    await expect(new FallbackProvider(a.p, b.p, { backupModel: "b" }).chat(req(), ctl.signal)).rejects.toBeInstanceOf(ProviderError);
    expect(b.calls).toHaveLength(0);
  });

  it("reports the backup's error when both fail, and is honest that a hosted backup is external", async () => {
    const a = fake("local", "local", () => new ProviderError("unavailable", "down")), b = fake("x", "external", () => new ProviderError("auth", "bad key"));
    const f = new FallbackProvider(a.p, b.p, { backupModel: "b" });
    await expect(f.chat(req())).rejects.toMatchObject({ kind: "auth" });
    expect(f.kind).toBe("external"); expect(f.id).toBe("local");
  });

  it("waits and asks the backup again when it says slow down, then gives up after a few tries", async () => {
    const a = fake("local", "local", () => new ProviderError("unavailable", "down"));
    let n = 0; const waits: number[] = [];
    const b = fake("x", "external", () => (++n < 3 ? new ProviderError("rate_limited", "slow") : reply("backup")));
    const f = new FallbackProvider(a.p, b.p, { backupModel: "b", sleep: async (ms) => { waits.push(ms); } });
    expect((await f.chat(req())).model).toBe("backup");
    expect(waits).toEqual([2_000, 5_000]);
    const c = fake("x", "external", () => new ProviderError("rate_limited", "slow")); waits.length = 0;
    await expect(new FallbackProvider(a.p, c.p, { backupModel: "b", sleep: async (ms) => { waits.push(ms); } }).chat(req())).rejects.toMatchObject({ kind: "rate_limited" });
    expect(waits).toEqual([2_000, 5_000, 10_000]);
  });

  it("goes back to the main provider when the backup fails too and the main one was only being skipped", async () => {
    let t = 0, mainWorks = false;
    const a = fake("local", "local", () => (mainWorks ? reply("main") : new ProviderError("timeout", "slow"))), b = fake("x", "external", () => reply("backup"));
    let backupDown = false; b.p.chat = async (r) => { b.calls.push(r); if (backupDown) throw new ProviderError("unavailable", "down"); return reply("backup"); };
    const f = new FallbackProvider(a.p, b.p, { backupModel: "b", cooldownMs: 300_000, now: () => t });
    await f.chat(req());                                   // main fails, backup answers, main is skipped from now on
    backupDown = true; mainWorks = true; t = 10_000;
    expect((await f.chat(req())).model).toBe("main");      // backup is down, so the skipped main provider gets another go
    expect(a.calls).toHaveLength(2);
    t = 20_000; backupDown = false;
    await f.chat(req()); expect(a.calls).toHaveLength(3);  // it answered, so it is no longer skipped
  });

  it("does not retry the main provider in the same call, and reports the backup's error when both are down", async () => {
    const a = fake("local", "local", () => new ProviderError("unavailable", "down")), b = fake("x", "external", () => new ProviderError("unavailable", "also down"));
    const f = new FallbackProvider(a.p, b.p, { backupModel: "b" });
    await expect(f.chat(req())).rejects.toMatchObject({ message: "also down" });
    expect(a.calls).toHaveLength(1);
  });

  it("does not wait for the backup when the run has no time left", async () => {
    const a = fake("local", "local", () => new ProviderError("unavailable", "down")), b = fake("x", "external", () => new ProviderError("rate_limited", "slow"));
    const waits: number[] = [];
    await expect(new FallbackProvider(a.p, b.p, { backupModel: "b", sleep: async (ms) => { waits.push(ms); } }).chat(req({ timeoutMs: 6_000 }))).rejects.toMatchObject({ kind: "rate_limited" });
    expect(waits).toEqual([]);
  });

  it("uses the JSON tool protocol on both when the backup has native tools switched off", () => {
    const a = fake("local", "local", () => reply("m")), b = fake("x", "external", () => reply("b"));
    b.p.capabilities.tools = false;
    expect(new FallbackProvider(a.p, b.p, { backupModel: "b" }).capabilities.tools).toBe(false);
  });

  it("is healthy when either provider is", async () => {
    const a = fake("local", "local", () => reply("m")), b = fake("x", "external", () => reply("b"));
    a.p.health = async () => ({ ok: false, latencyMs: 1, models: [], error: { kind: "unavailable", message: "down" } });
    expect((await new FallbackProvider(a.p, b.p, { backupModel: "b" }).health()).ok).toBe(true);
  });
});

describe("AI_FALLBACK_PROVIDER", () => {
  const env = { AI_LOCAL: "1", AI_OPENAI_URL: "https://api.example.test/v1", AI_OPENAI_KEY: "k", AI_OPENAI_MODEL: "gpt-oss", AI_DEFAULT_PROVIDER: "local" };
  it("wraps the default provider and keeps both registered", () => {
    const reg = createProviders({ ...env, AI_FALLBACK_PROVIDER: "openai_compat" });
    expect(reg.list().map((p) => p.id)).toEqual(["local", "openai_compat"]);
    expect(reg.get("local")!.label).toContain("backup");
    expect(reg.get("openai_compat")!.label).not.toContain("backup");
  });
  it("AI_OPENAI_TOOLS=off turns native tool calling off for the hosted API", () => {
    expect(createProviders({ ...env }).get("openai_compat")!.capabilities.tools).toBe(true);
    expect(createProviders({ ...env, AI_OPENAI_TOOLS: "off" }).get("openai_compat")!.capabilities.tools).toBe(false);
  });
  it("changes nothing when no backup is named", () => { expect(createProviders(env).get("local")!.label).not.toContain("backup"); });
  it("refuses a backup that is not switched on, or is the default itself", () => {
    expect(() => providerSettingsFromEnv({ ...env, AI_FALLBACK_PROVIDER: "anthropic" })).toThrow(/not switched on/);
    expect(() => providerSettingsFromEnv({ ...env, AI_FALLBACK_PROVIDER: "local" })).toThrow(/different provider/);
  });
});
