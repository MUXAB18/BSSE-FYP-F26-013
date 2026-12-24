import { describe, expect, it } from "vitest";
import { pdfFromJpeg, receiptFileName } from "./receipt-doc";

describe("receipt file", () => {
  it("builds a PDF whose index points at its objects and keeps the picture bytes", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    const text = Buffer.from(pdfFromJpeg(jpeg, 10, 20)).toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
    [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].forEach((m, i) => expect(text.slice(Number(m[1]), Number(m[1]) + 7)).toBe(`${i + 1} 0 obj`));
    expect(text).toContain("/Width 10 /Height 20");
    expect(text).toContain(Buffer.from(jpeg).toString("latin1"));
  });
  it("names the file safely", () => { expect(receiptFileName("INV/2027 1", "pdf")).toBe("Receipt-INV-2027-1.pdf"); expect(receiptFileName("INV-1", "pdf", false)).toBe("Payment-due-INV-1.pdf"); });
});
