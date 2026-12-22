import { randomUUID } from "node:crypto";
import { PermanentError, type Connectors, type ConnectionCtx } from "./types";

export interface FakeCall { kind: "send" | "post" | "appendRow" | "callWebhook"; connectionId: string; provider: string; args: Record<string, unknown> }
/**
 * Development and tests. Nothing leaves the machine. A secret containing "reject" fails permanently and one
 * containing "flaky" fails once per key, so retries and failures can be tried without any real account.
 */
export function fakeConnectors(): Connectors & { calls: FakeCall[]; flaky: Set<string> } {
  const calls: FakeCall[] = [], flaky = new Set<string>(), seen = new Map<string, string>();
  const act = async (kind: FakeCall["kind"], c: ConnectionCtx, key: string, args: Record<string, unknown>) => {
    const s = JSON.stringify(c.secret);
    if (s.includes("reject")) throw new PermanentError("The provider rejected the credentials");
    if (s.includes("flaky") && !flaky.has(key)) { flaky.add(key); throw new Error("Temporary provider error"); }
    if (seen.has(key)) return { id: seen.get(key)! };           // same key, same result: a provider that honours idempotency
    calls.push({ kind, connectionId: c.id, provider: c.provider, args });
    const id = `fake-${randomUUID().slice(0, 8)}`; seen.set(key, id); return { id };
  };
  return {
    calls, flaky,
    async check(c) { if (JSON.stringify(c.secret).includes("reject")) throw new PermanentError("The provider rejected the credentials"); return { meta: { checkedBy: "fake" } }; },
    async exchange(provider, code) {
      if (code.includes("reject")) throw new PermanentError("The provider refused the sign-in code");
      return { secret: { accessToken: `fake-token-${code}`, refreshToken: "fake-refresh" }, meta: { name: `Fake ${provider}` }, externalId: `fake-${provider}-1`, label: `Fake ${provider}`, expiresAt: new Date(Date.now() + 3600_000) };
    },
    send: (c, m) => act("send", c, m.key, { to: m.to, text: m.text, ...(m.email ? { email: m.email } : {}) }),
    post: (c, m) => act("post", c, m.key, { text: m.text, imageUrl: m.imageUrl }),
    appendRow: (c, m) => act("appendRow", c, m.key, { spreadsheetId: m.spreadsheetId, tab: m.tab, values: m.values }),
    callWebhook: (c, m) => act("callWebhook", c, m.key, { topic: m.topic, payload: m.payload }),
  };
}
