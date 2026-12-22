import { describe, expect, it } from "vitest";
import { accountIssue, looksTechnical, messageIssue } from "./email-issues";

const TECHNICAL = /\b(ECONN\w*|ETIMEDOUT|SMTP|OAuth|invalid_grant|token|status code|Prisma|undefined|\d{3} \d\.\d\.\d)\b/i;

describe("what a person is told about a mailbox", () => {
  it("says nothing while it works or is being connected", () => {
    expect(accountIssue({ provider: "gmail", status: "connected", phase: "ready" })).toBeNull();
    expect(accountIssue({ provider: "gmail", status: "needs_attention", phase: "connecting", raw: "Waiting for you to sign in" })).toBeNull();
  });
  it("asks to reconnect a Google or Microsoft account in the words the product promises", () => {
    expect(accountIssue({ provider: "gmail", status: "needs_attention", phase: "ready", raw: "invalid_grant: Token has been expired or revoked." }))
      .toEqual({ message: "Your Gmail connection needs to be refreshed. Please reconnect your account.", action: "reconnect", actionLabel: "Reconnect Gmail" });
    expect(accountIssue({ provider: "outlook", status: "needs_attention", phase: "ready" })?.message).toBe("Your Outlook connection needs to be refreshed. Please reconnect your account.");
  });
  it("sends a mail-server account to support rather than asking an ordinary person about hosts and ports", () => {
    expect(accountIssue({ provider: "email_smtp", status: "needs_attention", phase: "ready", raw: "535 5.7.8 Authentication failed" }))
      .toEqual({ message: "We couldn't connect your email account. Please check your connection details or contact support.", action: "contact_support", actionLabel: "Contact support" });
  });
  it("explains a sign-in that did not finish", () => {
    expect(accountIssue({ provider: "gmail", status: "needs_attention", phase: "failed", raw: "The sign-in was cancelled, so nothing was connected." })?.message).toMatch(/didn't allow/);
    expect(accountIssue({ provider: "gmail", status: "needs_attention", phase: "failed", raw: "already connected by someone else" })).toMatchObject({ action: "none", message: expect.stringMatching(/someone else/) });
    expect(accountIssue({ provider: "outlook", status: "needs_attention", phase: "failed", raw: "boom" })).toMatchObject({ action: "reconnect", actionLabel: "Connect Outlook again" });
  });
  it("never repeats what the provider said", () => {
    for (const raw of ["ECONNRESET", "invalid_grant", "535 5.7.8 Authentication failed SMTP", "TypeError: undefined is not a function"])
      for (const provider of ["gmail", "outlook", "email_smtp"]) for (const phase of ["ready", "failed"] as const) expect(accountIssue({ provider, status: "needs_attention", phase, raw })?.message).not.toMatch(TECHNICAL);
  });
});

describe("what a person is told about an email", () => {
  const issue = (status: string, code?: string, provider = "gmail") => messageIssue({ provider, status, code });
  it("says nothing when all is well, or the email has not started", () => {
    for (const s of ["accepted", "sending", "draft"]) expect(issue(s)).toBeNull();
    expect(issue("queued")).toBeNull();
  });
  it("gives a plain reason and one next step for every way an email can fail", () => {
    const cases: [string, string][] = [["auth", "reconnect"], ["permanent", "edit"], ["retries_exhausted", "retry"], ["unknown_outcome", "retry"], ["no_account", "connect"], ["invalid_message", "edit"], ["something_new", "retry"]];
    for (const [code, action] of cases) {
      const i = issue("failed", code)!;
      expect(i.action).toBe(action);
      expect(i.message.length).toBeGreaterThan(30);
      expect(i.message).not.toMatch(TECHNICAL);
      if (action !== "none") expect(i.actionLabel).not.toBe("");
    }
  });
  it("tells a mail-server account to contact support, not to reconnect", () => {
    expect(issue("failed", "auth", "email_smtp")).toMatchObject({ action: "contact_support", message: "We couldn't connect your email account. Please check your connection details or contact support." });
  });
  it("is calm about waiting and about a cancel the person asked for", () => {
    expect(issue("queued", "limit")).toMatchObject({ action: "wait", message: expect.stringMatching(/tomorrow/) });
    expect(issue("queued", "retrying")).toMatchObject({ action: "wait" });
    expect(issue("cancelled", "cancelled")).toMatchObject({ action: "none" });
  });
  it("flags a partly delivered email without calling it failed", () => {
    expect(issue("accepted", "partial")).toMatchObject({ action: "none", message: expect.stringMatching(/some of the recipients/) });
  });
});

describe("looksTechnical", () => {
  it("catches the wording we must never show", () => {
    for (const t of ["ECONNRESET", "Error: connect ETIMEDOUT 1.2.3.4:587", "invalid_grant", "SMTP 535", "OAuth token expired", "PrismaClientKnownRequestError"]) expect(looksTechnical(t)).toBe(true);
    for (const t of ["Your Gmail connection needs to be refreshed. Please reconnect your account.", "Please fill in: Invoice number."]) expect(looksTechnical(t)).toBe(false);
  });
});
