import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { PermanentError } from "./types";

/** What a message needs beyond a recipient and some text. All of it is optional. */
export interface EmailOptions {
  /** Default: the first line of the text. */
  subject?: string;
  /** Default: the text, escaped and with links made clickable. */
  html?: string;
  /** Shown as the sender's name, e.g. the company name. The address is always the connected account's. */
  fromName?: string;
  replyTo?: string;
  cc?: string[];
  bcc?: string[];
  attachments?: { filename: string; contentType: string; content: Buffer }[];
  /** Message-ID of the mail this answers, so mail clients keep one conversation. */
  inReplyTo?: string;
}

export const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;     // Gmail's simple send takes about 5 MB in all, and the encoding adds a third
const MAX_RECIPIENTS = 20;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text to simple, safe HTML: everything escaped first, then web links made clickable, blank lines become paragraphs. */
export function textToHtml(text: string): string {
  const para = text.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/).map((p) => {
    const safe = esc(p).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}">${u}</a>`).replace(/\n/g, "<br>");
    return `<p style="margin:0 0 12px">${safe}</p>`;
  }).join("");
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a">${para}</body></html>`;
}

/** The message as the bytes Gmail's API (or any mail server) expects: headers, text and HTML versions, attachments. */
export async function composeEmail(o: EmailOptions & { fromAddress: string; to: string | string[]; text: string; key: string; /** Default 20; the email queue passes the shared limit. */ maxRecipients?: number }): Promise<Buffer> {
  const to = Array.isArray(o.to) ? o.to : [o.to];
  const bad = [o.fromAddress, ...to, o.replyTo, ...(o.cc ?? []), ...(o.bcc ?? [])].filter((a): a is string => a !== undefined).find((a) => !EMAIL_RE.test(a));
  if (bad) throw new PermanentError(`Not a valid email address: ${bad.slice(0, 80)}`);
  const cap = o.maxRecipients ?? MAX_RECIPIENTS;
  if (to.length + (o.cc?.length ?? 0) + (o.bcc?.length ?? 0) > cap) throw new PermanentError(`At most ${cap} recipients per email`);
  const size = (o.attachments ?? []).reduce((n, a) => n + a.content.length, 0);
  if (size > MAX_ATTACHMENT_BYTES) throw new PermanentError("Attachments are over 4 MB in all. Send a link instead.");
  const subject = (o.subject ?? o.text.split("\n")[0] ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  if (!subject) throw new PermanentError("An email needs a subject");
  const domain = o.fromAddress.split("@")[1]!;
  // The stream transport builds the message and returns its bytes instead of sending; its typings do not describe that, so say it here.
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" } as never) as unknown as { sendMail(o: Record<string, unknown>): Promise<{ message: Buffer }> };
  const info = await transport.sendMail({
    from: o.fromName ? { name: o.fromName.replace(/[\r\n"]+/g, " ").slice(0, 100), address: o.fromAddress } : o.fromAddress,
    to, ...(o.cc?.length ? { cc: o.cc } : {}), ...(o.bcc?.length ? { bcc: o.bcc } : {}), ...(o.replyTo ? { replyTo: o.replyTo } : {}),
    subject, text: o.text, html: o.html ?? textToHtml(o.text), keepBcc: true,
    // The same step always gets the same Message-ID, so if a send is repeated the two copies are recognisably one message.
    messageId: `<${createHash("sha256").update(o.key).digest("hex").slice(0, 32)}@${domain}>`,
    headers: { "X-Exora-Key": o.key.replace(/[\r\n]+/g, " ").slice(0, 200) },
    ...(o.inReplyTo ? { inReplyTo: o.inReplyTo, references: o.inReplyTo } : {}),
    ...(o.attachments?.length ? { attachments: o.attachments.map((a) => ({ filename: a.filename.replace(/[\r\n/\\]+/g, "_").slice(0, 100), contentType: a.contentType, content: a.content })) } : {}),
  });
  return info.message as Buffer;
}
