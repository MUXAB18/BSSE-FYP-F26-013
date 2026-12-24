/**
 * The payment receipt as a file: drawn once on a canvas, then saved as a one-page A4 PDF (or a PNG), so the buyer gets the same
 * designed page whichever app it goes through. No library: a PDF holding one JPEG needs only a few objects.
 */
export interface ReceiptDoc {
  number: string; issued: string; from: { name: string; place: string };
  to: { name: string; contact?: string; address?: string };
  order: { code: string; po?: string; description: string }; label: string;
  payments: { date: string; reference: string; amount: string }[];
  total: string; due: string; paidInFull: boolean;
  /** When the money is due, shown on the unpaid version. */
  dueDate?: string;
}

export const receiptFileName = (number: string, ext: "pdf" | "png", paid = true) => `${paid ? "Receipt" : "Payment-due"}-${number.replace(/[^A-Za-z0-9-]+/g, "-")}.${ext}`;

/** One A4 page showing one JPEG, edge to edge. `width` and `height` are the JPEG's pixels. */
export function pdfFromJpeg(jpeg: Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], offsets: number[] = [];
  let size = 0;
  const put = (p: string | Uint8Array) => { const b = typeof p === "string" ? enc.encode(p) : p; parts.push(b); size += b.length; };
  const object = (n: number, ...body: (string | Uint8Array)[]) => { offsets[n] = size; put(`${n} 0 obj\n`); body.forEach(put); put("\nendobj\n"); };
  const draw = "q 595 0 0 842 0 0 cm /Im0 Do Q";
  put("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>");
  object(4, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, "\nendstream");
  object(5, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  const xref = size;
  put(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, "0")} 00000 n \n`).join("")}`);
  put(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const W = 1240, H = 1754, M = 100, INK = "#0e1118", MUTED = "#5d6578", LINE = "#e8ebf3";

async function draw(d: ReceiptDoc): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const c = canvas.getContext("2d")!;
  const font = getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
  await document.fonts?.ready;
  const text = (s: string, x: number, y: number, o: { size?: number; weight?: number; color?: string; align?: CanvasTextAlign; max?: number } = {}) => {
    c.font = `${o.weight ?? 400} ${o.size ?? 26}px ${font}`; c.fillStyle = o.color ?? INK; c.textAlign = o.align ?? "left";
    let t = s;
    if (o.max && c.measureText(t).width > o.max) { while (t.length > 1 && c.measureText(`${t}…`).width > o.max) t = t.slice(0, -1); t = `${t}…`; }
    c.fillText(t, x, y);
  };
  const rule = (y: number) => { c.fillStyle = LINE; c.fillRect(M, y, W - 2 * M, 2); };
  c.fillStyle = "#fff"; c.fillRect(0, 0, W, H);

  const logo = new Image();
  logo.src = "/brand/emblem.png";
  await logo.decode().then(() => c.drawImage(logo, M, 90, 110, 110)).catch(() => undefined);   // a missing logo must not stop the receipt
  text(d.from.name, M + 135, 140, { size: 38, weight: 700 });
  text(d.from.place, M + 135, 180, { size: 24, color: MUTED });
  const unpaid = !d.payments.length;
  text(unpaid ? "PAYMENT DUE" : "PAYMENT RECEIPT", W - M, 125, { size: 22, weight: 600, color: MUTED, align: "right" });
  text(d.number, W - M, 172, { size: 36, weight: 700, align: "right" });
  rule(240);

  text(unpaid ? "Billed to" : "Received from", M, 300, { size: 22, color: MUTED });
  text(d.to.name, M, 342, { size: 30, weight: 700, max: 560 });
  c.font = `400 24px ${font}`;
  const address: string[] = [];                                    // a long address wraps rather than being cut off
  for (const word of (d.to.address ?? "").split(" ").filter(Boolean)) {
    const last = address.at(-1);
    if (last !== undefined && c.measureText(`${last} ${word}`).width <= 560) address[address.length - 1] = `${last} ${word}`;
    else address.push(word);
  }
  [d.to.contact, ...address.slice(0, 3)].filter((x): x is string => !!x).forEach((s, i) => text(s, M, 380 + i * 34, { size: 24, color: MUTED, max: 560 }));
  const facts: [string, string][] = [["Date", d.issued], ["Order", d.order.code], ...(d.order.po ? [["PO", d.order.po] as [string, string]] : []), ["For", d.label], ...(unpaid && d.dueDate ? [["Due", d.dueDate] as [string, string]] : [])];
  facts.forEach(([k, v], i) => { text(k, 760, 300 + i * 42, { size: 24, color: MUTED }); text(v, 880, 300 + i * 42, { size: 24, weight: 600, max: W - M - 880 }); });
  text(d.order.description, M, 545, { size: 28, weight: 600, max: W - 2 * M });

  text("Payment date", M, 620, { size: 22, color: MUTED }); text("Reference", 420, 620, { size: 22, color: MUTED }); text("Amount", W - M, 620, { size: 22, color: MUTED, align: "right" });
  rule(644);
  let y = 696;
  if (unpaid) { text("No payment received yet.", M, y, { color: MUTED }); rule(y + 24); y += 72; }
  for (const p of d.payments.slice(0, 10)) {
    text(p.date, M, y); text(p.reference, 420, y, { max: 480 }); text(p.amount, W - M, y, { weight: 600, align: "right" });
    rule(y + 24); y += 72;
  }
  if (d.payments.length > 10) { text(`and ${d.payments.length - 10} earlier payments, included in the total`, M, y, { size: 22, color: MUTED }); y += 50; }

  y += 30;
  text(unpaid ? "Total due" : "Total received", 700, y, { size: 30, weight: 700 }); text(unpaid ? d.due : d.total, W - M, y, { size: 42, weight: 700, align: "right" });
  if (!unpaid) { text("Still due", 700, y + 56, { color: MUTED }); text(d.due, W - M, y + 56, { align: "right" }); }

  const stamp = unpaid ? "UNPAID" : d.paidInFull ? "PAID" : "PART PAID", colour = unpaid ? "#d64545" : d.paidInFull ? "#2e9e6a" : "#d98a1f";
  c.save();
  c.translate(M + 210, y + 80); c.rotate(-0.2);
  c.font = `800 72px ${font}`;
  const sw = c.measureText(stamp).width + 90;
  c.strokeStyle = colour; c.lineWidth = 8; c.beginPath(); c.roundRect(-sw / 2, -65, sw, 130, 22); c.stroke();
  text(stamp, 0, 26, { size: 72, weight: 800, color: colour, align: "center" });
  c.restore();

  rule(H - 170);
  text(unpaid ? `Please pay by bank transfer and quote ${d.number}.` : `Thank you for your payment. Please quote ${d.number} in any question about it.`, M, H - 115, { size: 22, color: MUTED });
  return canvas;
}

const blobOf = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("The receipt could not be drawn"))), type, quality));

/** Both files, made once, so sharing can happen straight from the click. */
export async function receiptFiles(d: ReceiptDoc): Promise<{ pdf: File; png: File }> {
  const canvas = await draw(d);
  const jpeg = new Uint8Array(await (await blobOf(canvas, "image/jpeg", 0.92)).arrayBuffer());
  return {
    pdf: new File([pdfFromJpeg(jpeg, W, H)], receiptFileName(d.number, "pdf", d.payments.length > 0), { type: "application/pdf" }),
    png: new File([await blobOf(canvas, "image/png")], receiptFileName(d.number, "png", d.payments.length > 0), { type: "image/png" }),
  };
}
