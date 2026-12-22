import { describe, expect, it } from "vitest";
import { composeEmail, textToHtml } from "../src/connectors/email";
import { PermanentError } from "../src/connectors/types";
import { decodeWord, parse } from "./mail-util";

const base = { fromAddress: "orders@musab.example", to: "buyer@nordball.example", key: "run1:0" };
const mail = async (o: Partial<Parameters<typeof composeEmail>[0]> = {}) => parse((await composeEmail({ ...base, text: "Lot 3 is packed\n\nTrack it: https://exora.test/track/abc", ...o })).toString());

describe("composing an email", () => {
  it("uses the first line as the subject and sends both a plain and an HTML version with a working link", async () => {
    const m = await mail();
    expect(m.headers.to).toBe("buyer@nordball.example");
    expect(decodeWord(m.headers.subject!)).toBe("Lot 3 is packed");
    expect(m.headers.from).toBe("orders@musab.example");
    const text = m.parts.find((p) => p.type === "text/plain")!, html = m.parts.find((p) => p.type === "text/html")!;
    expect(text.body).toContain("Track it: https://exora.test/track/abc");
    expect(html.body).toContain('<a href="https://exora.test/track/abc">https://exora.test/track/abc</a>');
  });

  it("takes an explicit subject, the company name as sender, a reply-to and copies", async () => {
    const m = await mail({ subject: "Your order has shipped", fromName: "Musab Industries", replyTo: "sales@musab.example", cc: ["boss@musab.example"], bcc: ["archive@musab.example"] });
    expect(decodeWord(m.headers.subject!)).toBe("Your order has shipped");
    expect(m.headers.from).toBe("Musab Industries <orders@musab.example>");
    expect(m.headers["reply-to"]).toBe("sales@musab.example");
    expect(m.headers.cc).toBe("boss@musab.example");
    expect(m.headers.bcc).toBe("archive@musab.example");          // Gmail needs it in the raw message to deliver the copy, and removes it before delivery
  });

  it("keeps Urdu and accented text intact in the subject, the sender name and the body", async () => {
    const m = await mail({ text: "آپ کا آرڈر تیار ہے\n\nمعزز خریدار، شکریہ — Café", fromName: "مصعب انڈسٹریز" });
    expect(decodeWord(m.headers.subject!)).toBe("آپ کا آرڈر تیار ہے");
    expect(decodeWord(m.headers.from!)).toContain("مصعب انڈسٹریز");
    expect(m.parts.find((p) => p.type === "text/plain")!.body).toContain("Café");
  });

  it("gives the same Message-ID every time the same step is sent, and a different one for another step", async () => {
    const a = await mail(), b = await mail(), c = await mail({ key: "run1:1" });
    expect(a.headers["message-id"]).toBe(b.headers["message-id"]);
    expect(a.headers["message-id"]).not.toBe(c.headers["message-id"]);
    expect(a.headers["message-id"]).toMatch(/^<[0-9a-f]{32}@musab\.example>$/);
  });

  it("cannot be tricked into adding headers through a subject, a name or an address", async () => {
    const raw = (await composeEmail({ ...base, text: "x", subject: "Hello\r\nBcc: evil@attacker.example", fromName: 'Evil"\r\nBcc: evil2@attacker.example' })).toString();
    const m = parse(raw);
    expect(m.headers.bcc).toBeUndefined();                          // no new header was created ...
    expect(raw).not.toMatch(/^Bcc:/im);
    expect(m.headers.subject).toBe("Hello Bcc: evil@attacker.example");   // ... the text stayed inside the one subject line
    await expect(composeEmail({ ...base, text: "x", to: "a@b.example\r\nBcc: evil@attacker.example" })).rejects.toBeInstanceOf(PermanentError);
    await expect(composeEmail({ ...base, text: "x", cc: ["not an address"] })).rejects.toBeInstanceOf(PermanentError);
  });

  it("escapes HTML in the text so a customer name cannot inject markup", async () => {
    expect(textToHtml('Hi <script>alert(1)</script> & "co"')).not.toContain("<script>");
    expect(textToHtml("see https://a.example/x?a=1&b=2.")).toContain('<a href="https://a.example/x?a=1&amp;b=2">');   // the full stop is not part of the link
    const m = await mail({ text: "Hello <b>x</b>\n\nbye" });
    expect(m.parts.find((p) => p.type === "text/html")!.body).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("attaches files, with safe names, up to 4 MB in all", async () => {
    const m = await mail({ attachments: [{ filename: "../report 3.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-1.4 hello") }] });
    const att = m.parts.find((p) => p.filename)!;
    expect(att.filename).toBe(".._report 3.pdf");
    expect(att.type).toBe("application/pdf"); expect(att.body).toContain("%PDF-1.4 hello");
    await expect(composeEmail({ ...base, text: "x", attachments: [{ filename: "big.bin", contentType: "application/octet-stream", content: Buffer.alloc(4 * 1024 * 1024 + 1) }] })).rejects.toThrow(/over 4 MB/);
  });

  it("refuses an email with no subject or too many recipients, as final failures (retrying cannot help)", async () => {
    await expect(composeEmail({ ...base, text: "\n\nbody only" })).rejects.toBeInstanceOf(PermanentError);
    await expect(composeEmail({ ...base, text: "x", cc: Array.from({ length: 20 }, (_, i) => `c${i}@x.example`) })).rejects.toThrow(/At most 20/);
  });
});
