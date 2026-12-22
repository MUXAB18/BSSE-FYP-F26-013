import type { EmailMessageDto, EmailStatus } from "@exora/shared";

/** How the screens name things. People never see "oauth", "smtp" or "queued". */
export const PROVIDER_NAME: Record<string, string> = { gmail: "Gmail", outlook: "Outlook", email_smtp: "your mail server" };
export const providerName = (p: string) => PROVIDER_NAME[p] ?? "your email";

type Tone = "ok" | "warn" | "danger" | "info" | "muted";
/**
 * "Accepted" means the provider took the message. It does not mean it reached an inbox: we cannot see that, so we never say "delivered".
 */
export function statusInfo(m: Pick<EmailMessageDto, "status" | "provider" | "scheduledAt">): { label: string; tone: Tone; note: string } {
  const who = providerName(m.provider);
  switch (m.status as EmailStatus) {
    case "draft": return { label: "Draft", tone: "muted", note: "Saved, not sent. Nothing goes out until you press Send." };
    case "queued": return m.scheduledAt && new Date(m.scheduledAt).getTime() > Date.now()
      ? { label: "Scheduled", tone: "info", note: `Will be sent ${whenText(m.scheduledAt)}.` }
      : { label: "Waiting to send", tone: "info", note: "It will go out in a moment." };
    case "sending": return { label: "Sending…", tone: "info", note: `Handing it to ${who}.` };
    case "accepted": return { label: m.provider === "email_smtp" ? "Accepted by mail server" : `Accepted by ${who}`, tone: "ok", note: `${m.provider === "email_smtp" ? "The mail server" : who} accepted it for sending. We can't see whether it reached the inbox.` };
    case "failed": return { label: "Didn't send", tone: "danger", note: "This email did not go out." };
    case "cancelled": return { label: "Cancelled", tone: "muted", note: "You cancelled this email before it was sent." };
  }
}

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** "just now", "5 minutes ago", "yesterday", or a date for older things. */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime(), d = now - t;
  if (Number.isNaN(t)) return "never";
  if (d < 0) return whenText(iso);
  if (d < MIN) return "just now";
  if (d < HOUR) { const n = Math.floor(d / MIN); return `${n} minute${n === 1 ? "" : "s"} ago`; }
  if (d < DAY) { const n = Math.floor(d / HOUR); return `${n} hour${n === 1 ? "" : "s"} ago`; }
  if (d < 2 * DAY) return "yesterday";
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
export function whenText(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} at ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}
export const recipientsText = (to: string[], more = 0) => (to.length ? `${to[0]}${to.length + more > 1 ? ` and ${to.length + more - 1} more` : ""}` : "No recipient yet");

export async function fileToBase64(f: File): Promise<string> {
  const buf = new Uint8Array(await f.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
export const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** The details a person typed or a template uses, found in text: {{customer_name}} -> customer_name. */
export const usedVariables = (...texts: string[]) => [...new Set(texts.flatMap((t) => [...t.matchAll(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g)].map((m) => m[1]!)))];
/** Plain text to a few simple paragraphs, for the preview. The server does this again when it sends. */
export const textToHtml = (t: string) => t.trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 12px">${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`).join("");
