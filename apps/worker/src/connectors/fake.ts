import { randomUUID } from "node:crypto";
import { PermanentError, RetryLaterError, type Connectors, type ConnectionCtx, type Secret } from "./types";

export interface FakeCall { kind: "send" | "sendEmail" | "post" | "appendRow" | "callWebhook"; connectionId: string; provider: string; args: Record<string, unknown> }
/**
 * Development and tests. Nothing leaves the machine. A secret containing "reject" fails permanently and one
 * containing "flaky" fails once per key, so retries and failures can be tried without any real account.
 */
export function fakeConnectors(): Connectors & { calls: FakeCall[]; flaky: Set<string>; revoked: { provider: string; secret: Secret }[] } {
  const calls: FakeCall[] = [], flaky = new Set<string>(), seen = new Map<string, string>(), revoked: { provider: string; secret: Secret }[] = [];
  const act = async (kind: FakeCall["kind"], c: ConnectionCtx, key: string, args: Record<string, unknown>) => {
    const s = JSON.stringify(c.secret);
    if (s.includes("reject")) throw new PermanentError("The provider rejected the credentials");
    if (s.includes("flaky") && !flaky.has(key)) { flaky.add(key); throw new Error("Temporary provider error"); }
    if (seen.has(key)) return { id: seen.get(key)! };           // same key, same result: a provider that honours idempotency
    calls.push({ kind, connectionId: c.id, provider: c.provider, args });
    const id = `fake-${randomUUID().slice(0, 8)}`; seen.set(key, id); return { id };
  };
  return {
    calls, flaky, revoked,
    async check(c) { if (JSON.stringify(c.secret).includes("reject")) throw new PermanentError("The provider rejected the credentials"); return { meta: { checkedBy: "fake" } }; },
    async exchange(provider, code, o) {
      if (code.includes("reject")) throw new PermanentError("The provider refused the sign-in code");
      // An email provider answers with a mailbox whose address comes from the code, so tests can link several.
      const mail = provider === "gmail" || provider === "outlook" ? `${code.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 20) || "user"}@${provider}.fake.example` : undefined;
      return { secret: { accessToken: `fake-token-${code}`, refreshToken: "fake-refresh", ...(mail ? { email: mail } : {}) }, meta: { name: `Fake ${provider}`, ...(mail ? { email: mail } : {}), ...(o?.codeVerifier ? { pkce: true } : {}) }, externalId: mail ?? `fake-${provider}-1`, label: mail ? `${provider === "gmail" ? "Gmail" : "Outlook"}: ${mail}` : `Fake ${provider}`, expiresAt: new Date(Date.now() + 3600_000) };
    },
    /** A recipient containing "reject" is refused for good, one containing "flaky" fails once per key, "slow" is a provider that asks us to wait, "partial" is accepted with one recipient turned away. */
    async sendEmail(c, m) {
      const all = [...m.to, ...(m.cc ?? []), ...(m.bcc ?? [])].join(",");
      if (all.includes("reject")) throw new PermanentError("The provider refused this recipient");
      if (all.includes("slow") && !flaky.has(`slow:${m.key}`)) { flaky.add(`slow:${m.key}`); throw new RetryLaterError("The provider asked us to slow down", 30_000); }
      const r = await act("sendEmail", c, m.key, { to: m.to, cc: m.cc ?? [], bcc: m.bcc ?? [], replyTo: m.replyTo, subject: m.subject, text: m.text, html: m.html, fromName: m.fromName, attachments: (m.attachments ?? []).map((a) => ({ filename: a.filename, bytes: a.content.length })) });
      return all.includes("partial") ? { ...r, warning: "The mail server turned away 1 recipient" } : r;
    },
    async revoke(provider, secret) { revoked.push({ provider, secret }); },
    send: (c, m) => act("send", c, m.key, { to: m.to, text: m.text, ...(m.email ? { email: m.email } : {}) }),
    post: (c, m) => act("post", c, m.key, { text: m.text, imageUrl: m.imageUrl }),
    appendRow: (c, m) => act("appendRow", c, m.key, { spreadsheetId: m.spreadsheetId, tab: m.tab, values: m.values }),
    callWebhook: (c, m) => act("callWebhook", c, m.key, { topic: m.topic, payload: m.payload }),
  };
}
