import { describe, expect, it } from "vitest";
import { addressFor, messageFor, render, validateReport } from "./index";

const facts = { stage: "Hand stitching", qtyDone: "500" };
describe("report validation", () => {
  it("accepts text whose numbers come from facts", () => { expect(validateReport("{{stage}}: {{qtyDone}} passed.", facts, [])).toEqual([]); });
  it("rejects typed numbers, unknown facts, vendor names and empty text", () => {
    expect(validateReport("We did 500.", facts, [])[0]).toContain("Typed number");
    expect(validateReport("{{nope}}", facts, [])[0]).toContain("Unknown fact");
    expect(validateReport("By Rehman Stitching. {{stage}}", facts, ["Rehman Stitching"])[0]).toContain("vendor");
    expect(validateReport("  ", facts, [])).toContain("The report is empty.");
  });
  it("catches non-ASCII digits as well", () => { expect(validateReport("٥٠٠ pieces", facts, [])[0]).toContain("Typed number"); });
});
describe("messages", () => {
  it("adds the tracking link as a fact and shortens WhatsApp", () => {
    const t = "Hello,\n\n{{stage}} done.\n\nThanks for waiting.\n\nMusab";
    const email = messageFor("email", t, facts, "https://x.test/t/1", []);
    const wa = messageFor("whatsapp", t, facts, "https://x.test/t/1", []);
    expect("text" in email && email.text).toContain("Thanks for waiting");
    expect("text" in wa && wa.text).not.toContain("Thanks for waiting");
    expect("text" in wa && wa.text).toContain("https://x.test/t/1");
  });
  it("blocks a message that would leak a vendor", () => { expect(messageFor("email", "Made by Noor Unit {{stage}}", facts, "u", ["Noor Unit"])).toHaveProperty("error"); });
  it("finds addresses per channel", () => {
    const c = { email: "a@b.example", phoneE164: null };
    expect(addressFor("email", c)).toBe("a@b.example");
    expect(addressFor("whatsapp", c)).toBe("");
    expect(render("{{stage}}", facts)).toBe("Hand stitching");
  });
});
