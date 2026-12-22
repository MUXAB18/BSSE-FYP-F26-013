import { describe, expect, it } from "vitest";
import { bareAddress, htmlToText, MissingVariables, renderEmail, sanitizeEmailHtml, templateVariables, textToHtml, UnknownVariables } from "./email";

const T = (subject: string, bodyHtml: string, bodyText = "") => ({ subject, bodyHtml, bodyText });

describe("template variables", () => {
  it("finds the names a template uses, once each, with or without spaces inside the braces", () => {
    expect(templateVariables("Hi {{customer_name}}", "<p>{{ customer_name }} owes {{invoice_amount}}</p>", "{{order_code}}").used.sort()).toEqual(["customer_name", "invoice_amount", "order_code"]);
  });
  it("reports names that are not on the list, including look-alikes from the automation syntax", () => {
    const u = templateVariables("{{custmer_name}} {{customer.name}} {{ Customer_Name }} {{}} {{customer_email}}").unknown;
    expect(u).toEqual(["custmer_name", "customer.name", "Customer_Name", "(empty)"]);
  });
});

describe("rendering", () => {
  const values = { customer_name: "Nordball GmbH", invoice_amount: "EUR 12,400.00", tracking_url: "https://exora.example/track/abc" };

  it("fills subject, html and text, and makes a text part from the html when none is given", () => {
    const r = renderEmail(T("Invoice for {{customer_name}}", "<p>Dear {{customer_name}},</p><p>Please pay {{invoice_amount}}.</p>"), values);
    expect(r.subject).toBe("Invoice for Nordball GmbH");
    expect(r.html).toBe("<p>Dear Nordball GmbH,</p><p>Please pay EUR 12,400.00.</p>");
    expect(r.text).toBe("Dear Nordball GmbH,\n\nPlease pay EUR 12,400.00.");
  });

  it("uses the given text part as it is", () => {
    expect(renderEmail(T("s", "<p>x</p>", "Plain {{customer_name}}"), values).text).toBe("Plain Nordball GmbH");
  });

  it("stops when a value is missing, naming it, instead of sending a blank", () => {
    const run = () => renderEmail(T("Hi {{customer_name}}", "<p>{{order_code}} and {{order_status}}</p>"), values);
    expect(run).toThrow(MissingVariables);
    try { run(); } catch (e) { expect((e as MissingVariables).names).toEqual(["order_code", "order_status"]); expect((e as Error).message).toMatch(/nothing was sent/); }
  });

  it("treats an empty or blank value as missing", () => {
    expect(() => renderEmail(T("{{customer_name}}", "<p>x</p>"), { customer_name: "   " })).toThrow(MissingVariables);
  });

  it("refuses a name that is not on the list", () => {
    expect(() => renderEmail(T("Hi {{custmer_name}}", "<p>x</p>"), values)).toThrow(UnknownVariables);
  });

  it("escapes values in the html so a name cannot inject markup, but not in the plain text", () => {
    const r = renderEmail(T("s", "<p>{{customer_name}}</p>", "{{customer_name}}"), { customer_name: `<img src=x onerror=alert(1)> & "Co"` });
    expect(r.html).toBe("<p>&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Co&quot;</p>");
    expect(r.html).not.toContain("<img");
    expect(r.text).toBe(`<img src=x onerror=alert(1)> & "Co"`);
  });

  it("keeps a subject on one line, whatever the value holds, so it cannot add a header", () => {
    const r = renderEmail(T("Hello {{customer_name}}", "<p>x</p>"), { customer_name: "Eve\r\nBcc: victim@example.test" });
    expect(r.subject).toBe("Hello Eve Bcc: victim@example.test");
    expect(r.subject).not.toMatch(/[\r\n]/);
  });

  it("does not let a value turn a link into javascript", () => {
    const r = renderEmail(T("s", `<a href="{{tracking_url}}">track</a>`), { tracking_url: "javascript:alert(1)" });
    expect(r.html).toBe("<a>track</a>");
    expect(renderEmail(T("s", `<a href="{{tracking_url}}">track</a>`), values).html).toBe(`<a href="https://exora.example/track/abc">track</a>`);
  });

  it("previews with sample values and says which ones it made up", () => {
    const r = renderEmail(T("Hi {{customer_name}}", "<p>{{invoice_number}}</p>"), { customer_name: "Real Co" }, { preview: true });
    expect(r.subject).toBe("Hi Real Co");
    expect(r.html).toBe("<p>INV-0042</p>");
    expect(r.samples).toEqual(["invoice_number"]);
  });

  it("cuts a very long subject", () => {
    expect(renderEmail(T("{{customer_name}}", "<p>x</p>"), { customer_name: "x".repeat(450) }).subject).toHaveLength(200);
  });
});

describe("cleaning html", () => {
  const clean = sanitizeEmailHtml;

  it("keeps ordinary email markup", () => {
    const html = `<table width="600" cellpadding="0"><tr><td align="center" style="color:#333;padding:8px"><h1>Hello</h1><p><b>bold</b> <i>it</i> <a href="https://ok.test/a?x=1&amp;y=2" title="t">link</a></p><ul><li>one</li></ul><img src="https://ok.test/logo.png" alt="Logo" width="120"></td></tr></table>`;
    expect(clean(html)).toBe(html);
  });

  it("keeps Urdu text and right-to-left direction", () => {
    expect(clean(`<p dir="rtl" lang="ur">آپ کا آرڈر تیار ہے</p>`)).toBe(`<p dir="rtl" lang="ur">آپ کا آرڈر تیار ہے</p>`);
  });

  it.each([
    ["a script", `<p>a</p><script>alert(1)</script><p>b</p>`, "<p>a</p><p>b</p>"],
    ["a script with attributes and odd case", `<ScRiPt type="x">alert(1)</sCrIpT>ok`, "ok"],
    ["a script that never closes", `ok<script>alert(1)`, "ok"],
    ["a style block", `<style>p{color:red}</style>text`, "text"],
    ["an iframe", `<iframe src="https://evil.test"></iframe>after`, "after"],
    ["an object and embed", `<object data="x"></object><embed src="y">z`, "z"],
    ["svg with an onload", `<svg onload="alert(1)"><circle/></svg>done`, "done"],
    ["a form control", `<form action="https://evil.test"><input name=a></form>t`, "t"],
    ["an html comment and conditional comment", `a<!-- x -->b<!--[if mso]><v:x><![endif]-->c`, "abc"],
    ["a doctype", `<!DOCTYPE html><p>x</p>`, "<p>x</p>"],
  ])("removes %s", (_n, input, want) => { expect(clean(input)).toBe(want); });

  it.each([
    ["javascript: link", `<a href="javascript:alert(1)">x</a>`],
    ["javascript: in other case", `<a href=" JaVaScRiPt:alert(1)">x</a>`],
    ["entity-encoded javascript", `<a href="&#106;avascript:alert(1)">x</a>`],
    ["hex entity javascript", `<a href="&#x6A;avascript:alert(1)">x</a>`],
    ["javascript with a tab inside", `<a href="jav&#x09;ascript:alert(1)">x</a>`],
    ["javascript with a colon entity", `<a href="javascript&colon;alert(1)">x</a>`],
    ["data: link", `<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>`],
    ["vbscript: link", `<a href="vbscript:msgbox(1)">x</a>`],
    ["relative link", `<a href="/admin">x</a>`],
  ])("drops the href of a %s but keeps the text", (_n, input) => { expect(clean(input)).toBe("<a>x</a>"); });

  it("drops event handlers and unknown attributes", () => {
    expect(clean(`<p onclick="x()" class="c" id="i" data-x="1" style="color:red">a</p>`)).toBe(`<p style="color:red">a</p>`);
    expect(clean(`<img src="https://ok.test/a.png" onerror="alert(1)" onload=x>`)).toBe(`<img src="https://ok.test/a.png">`);
  });

  it("drops an image whose source is not https, and a tag that has no source at all", () => {
    expect(clean(`<img src="http://ok.test/a.png">`)).toBe("");
    expect(clean(`<img src="javascript:alert(1)">`)).toBe("");
    expect(clean(`<img src=x onerror=alert(1)>`)).toBe("");
    expect(clean(`<img src="data:image/png;base64,AAAA">`)).toBe("");
  });

  it("keeps only harmless style properties", () => {
    expect(clean(`<div style="background:url(javascript:alert(1));color:red;position:fixed;width:expression(alert(1));font-size:14px">x</div>`)).toBe(`<div style="color:red;font-size:14px">x</div>`);
    expect(clean(`<div style="background-image:url(https://t.test/p.gif)">x</div>`)).toBe("<div>x</div>");
    expect(clean(`<div style="color:red\\0;">x</div>`)).toBe("<div>x</div>");
  });

  it("shows a stray angle bracket as text and escapes the rest", () => {
    expect(clean(`1 < 2 and 3 > 2 & more &amp; done`)).toBe("1 &lt; 2 and 3 &gt; 2 &amp; more &amp; done");
    expect(clean(`a <b and c`)).toBe("a &lt;b and c");
  });

  it("closes what was left open and drops closers that match nothing", () => {
    expect(clean("<div><p><b>x")).toBe("<div><p><b>x</b></p></div>");
    expect(clean("x</div></p>y")).toBe("xy");
    expect(clean("<b><i>x</b>y")).toBe("<b><i>x</i></b>y");
  });

  it("drops unknown tags but keeps what is inside them", () => {
    expect(clean(`<center><marquee>hello</marquee></center>`)).toBe("hello");
  });

  it("keeps a placeholder href for a template, to be checked when it is filled in", () => {
    expect(clean(`<a href="{{tracking_url}}">t</a>`)).toBe(`<a href="{{tracking_url}}">t</a>`);
  });

  it("gives the same answer when applied twice", () => {
    for (const input of [`<p onclick=x>a &amp; b <script>x</script><a href="javascript:1">l</a></p>`, `<<b>x</b>`, `<div><p>a</div></p>`, "a < b", `<img src="https://ok.test/a.png"><a href='https://ok.test'>x</a>`]) {
      const once = clean(input);
      expect(clean(once)).toBe(once);
    }
  });

  it("stays fast on hostile input", () => {
    const t0 = Date.now();
    clean("<a ".repeat(60_000));
    clean("<a b='".repeat(30_000));
    clean("<div>".repeat(50_000));
    clean(`<p ${"x ".repeat(50_000)}>`);
    expect(Date.now() - t0).toBeLessThan(3_000);
  });

  it("does not nest without limit", () => {
    const out = clean("<div>".repeat(500) + "x");
    expect((out.match(/<div>/g) ?? []).length).toBe(100);
  });
});

describe("text conversion", () => {
  it("turns html into readable text with links spelled out", () => {
    expect(htmlToText(`<p>Hello <b>Ana</b>,</p><p>See <a href="https://x.test/t">the tracker</a> or <a href="https://y.test">https://y.test</a>.</p><ul><li>one</li><li>two</li></ul>`))
      .toBe("Hello Ana,\n\nSee the tracker (https://x.test/t) or https://y.test.\n\n- one\n- two");
  });
  it("decodes entities", () => { expect(htmlToText("<p>Tom &amp; Jerry &lt;3</p>")).toBe("Tom & Jerry <3"); });

  it("turns plain text into escaped html with clickable links and paragraphs", () => {
    const h = textToHtml("Hi <b>Ana</b>\n\nSee https://x.test/a?b=1.");
    expect(h).toContain("Hi &lt;b&gt;Ana&lt;/b&gt;");
    expect(h).toContain(`<a href="https://x.test/a?b=1">https://x.test/a?b=1</a>.`);
    expect(h.match(/<p /g)).toHaveLength(2);
  });
});

describe("addresses", () => {
  it("finds the address in a display form", () => {
    expect(bareAddress("Musab Industries <orders@musab.example>")).toBe("orders@musab.example");
    expect(bareAddress("orders@musab.example")).toBe("orders@musab.example");
  });
});
