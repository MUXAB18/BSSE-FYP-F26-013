/**
 * Stand-in for the LLM order intake (F-ORD-11) while no API exists: plain pattern matching, no network.
 * Same contract: every field has a confidence and nothing is saved without a person confirming.
 */
export interface Extracted<T> { value: T; confidence: "high" | "low"; }
export interface IntakeDraft {
  buyerPoNo?: Extracted<string>;
  quantity?: Extracted<number>;
  unitPrice?: Extracted<number>;
  currency?: Extracted<"USD" | "EUR" | "GBP">;
  requestedShipDate?: Extracted<string>;
  templateId?: Extracted<string>;
  incoterm?: Extracted<string>;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function extractOrder(text: string, today: string): IntakeDraft {
  const out: IntakeDraft = {};
  const po = /\b(?:po|p\.o\.|purchase order)\s*(?:no\.?|number|#|:)*\s*([a-z]*[-/]?\d[\w-/]*)/i.exec(text);
  if (po) out.buyerPoNo = { value: po[1], confidence: "high" };

  const unitQty = /(\d[\d,]*)\s*(?:pcs|pieces|balls|footballs|pairs|sets|units|shirts|jerseys|kits)\b/i.exec(text);
  const anyQty = /\b(\d{1,3}(?:,\d{3})+|\d{3,6})\b/.exec(text.replace(po?.[0] ?? "", "").replace(/\b20\d\d\b/g, ""));
  const qty = unitQty ?? anyQty;
  if (qty) out.quantity = { value: Number(qty[1].replace(/,/g, "")), confidence: unitQty ? "high" : "low" };

  const price = /([$€£])\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*(usd|eur|gbp)\b/i.exec(text);
  if (price) {
    const c = ({ $: "USD", "€": "EUR", "£": "GBP" } as const)[price[1] as "$"] ?? (price[4].toUpperCase() as "USD");
    const each = /each|per|\/\s*(?:pc|ball|pair)/i.test(text);
    out.unitPrice = { value: Number(price[2] ?? price[3]), confidence: each ? "high" : "low" };
    out.currency = { value: c, confidence: "high" };
  }

  const isoDate = /\b(20\d\d-\d\d-\d\d)\b/.exec(text);
  const worded = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.exec(text);
  if (isoDate) out.requestedShipDate = { value: isoDate[1], confidence: "high" };
  else if (worded) {
    const md = `${String(MONTHS.indexOf(worded[2].toLowerCase()) + 1).padStart(2, "0")}-${worded[1].padStart(2, "0")}`;
    const year = Number(today.slice(0, 4));
    out.requestedShipDate = { value: `${md < today.slice(5) ? year + 1 : year}-${md}`, confidence: "low" };
  }

  const product: [RegExp, string, "high" | "low"][] = [
    [/thermo/i, "fb-thermo", "high"], [/hand[- ]?(?:stitch|sewn)/i, "fb-hand", "high"],
    [/glove/i, "gloves", "high"], [/jersey|shirt|kit|garment/i, "garment", "high"],
    [/forceps|scissor|surgical|instrument/i, "surgical", "high"], [/ball/i, "fb-machine", "low"],
  ];
  const hit = product.find(([re]) => re.test(text));
  if (hit) out.templateId = { value: hit[1], confidence: hit[2] };

  const inc = /\b(EXW|FOB|CIF|CFR|DAP|DDP)\b/i.exec(text);
  if (inc) out.incoterm = { value: inc[1].toUpperCase(), confidence: "high" };
  return out;
}
