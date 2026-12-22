import { describe, expect, it } from "vitest";
import { recipientsText, sizeText, statusInfo, textToHtml, timeAgo, usedVariables } from "./plain";

const NOW = Date.parse("2027-03-10T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("how an email's state is worded", () => {
  it("never says delivered: the most it says is that the provider accepted it", () => {
    for (const provider of ["gmail", "outlook", "email_smtp"]) {
      const a = statusInfo({ status: "accepted", provider, scheduledAt: null } as never);
      expect(`${a.label} ${a.note}`).not.toMatch(/deliver|received|inbox,? (and|so)/i);
      expect(a.note).toMatch(/can't see whether it reached the inbox/);
    }
    expect(statusInfo({ status: "accepted", provider: "gmail", scheduledAt: null } as never).label).toBe("Accepted by Gmail");
    expect(statusInfo({ status: "accepted", provider: "email_smtp", scheduledAt: null } as never).label).toBe("Accepted by mail server");
  });
  it("names every state in plain words", () => {
    const l = (status: string) => statusInfo({ status, provider: "gmail", scheduledAt: null } as never).label;
    expect([l("draft"), l("queued"), l("sending"), l("failed"), l("cancelled")]).toEqual(["Draft", "Waiting to send", "Sending…", "Didn't send", "Cancelled"]);
  });
  it("calls a message waiting for a future time scheduled, and one whose time has passed waiting", () => {
    const future = new Date(Date.now() + 3_600_000).toISOString(), past = new Date(Date.now() - 3_600_000).toISOString();
    expect(statusInfo({ status: "queued", provider: "gmail", scheduledAt: future } as never).label).toBe("Scheduled");
    expect(statusInfo({ status: "queued", provider: "gmail", scheduledAt: past } as never).label).toBe("Waiting to send");
  });
});

describe("times and sizes", () => {
  it("says how long ago, the way a person would", () => {
    expect(timeAgo(null)).toBe("never");
    expect(timeAgo("nonsense")).toBe("never");
    expect(timeAgo(ago(20_000), NOW)).toBe("just now");
    expect(timeAgo(ago(60_000), NOW)).toBe("1 minute ago");
    expect(timeAgo(ago(5 * 60_000), NOW)).toBe("5 minutes ago");
    expect(timeAgo(ago(3 * 3_600_000), NOW)).toBe("3 hours ago");
    expect(timeAgo(ago(30 * 3_600_000), NOW)).toBe("yesterday");
    expect(timeAgo(ago(10 * 86_400_000), NOW)).toMatch(/Feb 2027/);
  });
  it("writes file sizes simply", () => {
    expect([sizeText(500), sizeText(2048), sizeText(3 * 1024 * 1024)]).toEqual(["500 B", "2 KB", "3.0 MB"]);
  });
  it("summarises recipients", () => {
    expect(recipientsText([])).toBe("No recipient yet");
    expect(recipientsText(["a@x.example"])).toBe("a@x.example");
    expect(recipientsText(["a@x.example", "b@x.example"], 1)).toBe("a@x.example and 2 more");
  });
});

describe("details written into a message", () => {
  it("finds each {{detail}} once, whatever the spacing", () => {
    expect(usedVariables("Hello {{customer_name}}", "{{ customer_name }} and {{order_code}}", "{{Not_Valid}} {{ok1}}")).toEqual(["customer_name", "order_code", "ok1"]);
    expect(usedVariables("no details here")).toEqual([]);
  });
  it("turns typed text into paragraphs and never lets markup through", () => {
    const html = textToHtml("Hello <b>there</b> & welcome\nsecond line\n\nNew paragraph");
    expect(html).toContain("&lt;b&gt;there&lt;/b&gt; &amp; welcome<br>second line");
    expect(html.match(/<p /g)).toHaveLength(2);
    expect(html).not.toContain("<b>");
  });
});
