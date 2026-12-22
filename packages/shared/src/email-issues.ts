import { z } from "zod";

/**
 * What a person is told when something goes wrong with email (docs/EMAIL_INTEGRATION.md §7). Ordinary users never see a provider's
 * wording, a status code or a host name: they see one plain sentence and one thing to do about it. The raw reason is still stored, and only
 * an administrator (email.manage) is sent it, as `detail`.
 */
export const ISSUE_ACTIONS = ["reconnect", "retry", "edit", "connect", "wait", "contact_support", "none"] as const;
export const issueActionSchema = z.enum(ISSUE_ACTIONS);
export type IssueAction = z.infer<typeof issueActionSchema>;
export const emailIssueDto = z.object({
  /** One or two sentences, in plain words, that say what happened. */
  message: z.string(),
  /** What the person can do next. The screen turns this into a button. */
  action: issueActionSchema,
  /** The button's words, e.g. "Reconnect Gmail". Empty when there is nothing to press. */
  actionLabel: z.string(),
});
export type EmailIssue = z.infer<typeof emailIssueDto>;

const NAMES: Record<string, string> = { gmail: "Gmail", outlook: "Outlook", email_smtp: "email" };
export const providerName = (provider: string) => NAMES[provider] ?? "email";
const oauth = (p: string) => p === "gmail" || p === "outlook";
const issue = (message: string, action: IssueAction, actionLabel = ""): EmailIssue => ({ message, action, actionLabel });

/** A mailbox that is not working. `status` is the connection's status; `raw` is what the worker stored when it last tried. */
export function accountIssue(a: { provider: string; status: string; phase: "ready" | "connecting" | "failed"; raw?: string | null }): EmailIssue | null {
  if (a.status === "connected" || a.phase === "connecting") return null;
  const name = providerName(a.provider), raw = a.raw ?? "";
  if (a.phase === "failed") {
    if (/cancel|denied|declin|not allow/i.test(raw)) return issue(`You didn't allow Exora to send email, so nothing was connected. Try again and choose Allow.`, "reconnect", `Connect ${name} again`);
    if (/someone else|another person/i.test(raw)) return issue(`This ${name} account is already connected by someone else in your company. Ask them to share it, or use a different account.`, "none");
    if (/already used|link has expired|expired/i.test(raw)) return issue(`That sign-in took too long or was already used. Please start again.`, "reconnect", `Connect ${name} again`);
    return oauth(a.provider)
      ? issue(`We couldn't finish connecting your ${name}. Please try again.`, "reconnect", `Connect ${name} again`)
      : issue("We couldn't connect your email account. Please check your connection details or contact support.", "contact_support", "Contact support");
  }
  return oauth(a.provider)
    ? issue(`Your ${name} connection needs to be refreshed. Please reconnect your account.`, "reconnect", `Reconnect ${name}`)
    : issue("We couldn't connect your email account. Please check your connection details or contact support.", "contact_support", "Contact support");
}

/** A message that did not go out as asked (or is waiting longer than usual). `code` is the message's `error_code`. */
export function messageIssue(m: { provider: string; status: string; code?: string | null }): EmailIssue | null {
  const name = providerName(m.provider), code = m.code ?? "";
  if (m.status === "accepted") return code === "partial" ? issue("Sent, but some of the recipients could not receive it. Please check their addresses.", "none") : null;
  if (m.status === "cancelled") return issue("You cancelled this email, so it was not sent.", "none");
  if (m.status === "draft" || m.status === "sending") return null;
  if (m.status === "queued") {
    if (code === "limit") return issue("This account has reached its sending limit for today. The email will go out automatically tomorrow.", "wait");
    if (code === "retrying") return issue("There was a temporary problem. We will try again automatically in a few minutes.", "wait");
    return null;
  }
  switch (code) {
    case "auth": return oauth(m.provider)
      ? issue(`Your ${name} connection needs to be refreshed. Please reconnect your account, then send this email again.`, "reconnect", `Reconnect ${name}`)
      : issue("We couldn't connect your email account. Please check your connection details or contact support.", "contact_support", "Contact support");
    case "permanent": return issue("The email service would not accept this message. Please check the address and the message, then try again.", "edit", "Edit and send again");
    case "retries_exhausted": return issue("We tried several times but couldn't send this email. Please try again in a few minutes.", "retry", "Try again");
    case "unknown_outcome": return issue("Something interrupted this email, so we can't be sure it went out. Please look in your Sent folder before sending it again.", "retry", "Send it again");
    case "no_account": return issue("The email account used for this message has been removed. Connect an account and send it again.", "connect", "Connect an email account");
    case "invalid_message": return issue("Part of this message couldn't be sent, for example an attachment that is no longer stored. Please write it again.", "edit", "Edit and send again");
    default: return issue("Something went wrong while sending this email. Please try again. If it keeps happening, contact support.", "retry", "Try again");
  }
}

/**
 * Any error the API itself raises on a mailbox or message screen (a refusal, a limit). The fixed wording above covers what happens
 * *after* a message is queued; this covers what a person is told when pressing a button is refused. The API's own refusals are already
 * written for people (see the services), so this only guards against ones that were not.
 */
export const looksTechnical = (text: string) => /\b(ECONN\w*|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|\d{3} \d\.\d\.\d|SMTP|OAuth|invalid_grant|token|Prisma\w*|stack|undefined|TypeError|status code)\b/i.test(text);
