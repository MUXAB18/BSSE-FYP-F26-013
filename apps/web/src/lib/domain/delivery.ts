import { stageName, templateById } from "../demo/catalog";
import type { AppData, Buyer, Channel, Delivery, DeliveryState, Order, Report } from "../types";
import { producedPct } from "./orders";
import { render, validateReport } from "./reports";

/**
 * F-AI-04 / F-NTF-04 delivery, with a FAKE provider (PROVIDERS=fake). Nothing leaves the browser.
 * It follows the real contract: a report becomes one queued delivery per channel, each retry is
 * idempotent, a failed WhatsApp or SMS falls back to email, and the buyer only gets the buyer projection.
 */
export const CHANNELS: { id: Channel; label: string; note: string }[] = [
  { id: "email", label: "Email", note: "Full report with a tracking link" },
  { id: "whatsapp", label: "WhatsApp", note: "Short message with a tracking link" },
  { id: "sms", label: "SMS", note: "Plain text, for customers without WhatsApp" },
  { id: "portal", label: "Customer portal", note: "Shown in the customer's own order view" },
];
export const channelLabel = (c: Channel) => CHANNELS.find((x) => x.id === c)!.label;

export const trackingToken = (o: Pick<Order, "id">) => `trk-${o.id}`;
export const trackingUrl = (o: Pick<Order, "id">) => `https://exora.example/track/${trackingToken(o)}`;

/** Where a message to this customer would go on a channel. Empty means we have nothing on file. */
export function addressFor(channel: Channel, b: Buyer): string {
  const main = b.crm.contacts[0];
  if (channel === "email") return b.contactEmail || main?.email || "";
  if (channel === "portal") return b.portalStatus === "active" ? "Customer portal" : "";
  return main?.phone ?? "";
}

export function defaultPrefs(buyers: Buyer[]): Record<string, Channel[]> {
  return Object.fromEntries(buyers.map((b) => [b.id, [
    "email" as Channel, ...(b.portalStatus === "active" ? ["portal" as Channel] : []),
    ...(b.crm.messages.some((m) => m.channel === "WhatsApp") ? ["whatsapp" as Channel] : []),
  ]]));
}

/** The words that go out. Facts are filled by code, and the link is a fact too. */
export function messageFor(r: Report, o: Order, channel: Channel, vendorNames: string[]): { text: string } | { error: string } {
  const template = `${r.template}\n\nTrack this order any time: {{link}}`;
  const facts = { ...r.facts, link: trackingUrl(o) };
  const errors = validateReport(template, facts, vendorNames);
  if (errors.length) return { error: errors[0] };
  const full = render(template, facts);
  // WhatsApp and SMS are short: keep the first paragraph, then the link.
  return { text: channel === "email" || channel === "portal" ? full : `${full.split("\n\n").slice(0, 2).join("\n\n")}\n\nTrack: ${trackingUrl(o)}` };
}

/** One delivery per channel. Ids are fixed per report and channel, so queuing twice changes nothing. */
export function planDeliveries(r: Report, b: Buyer, o: Order, channels: Channel[], vendorNames: string[], at: string, fallbackFor?: Channel): Delivery[] {
  return channels.map((channel): Delivery => {
    const m = messageFor(r, o, channel, vendorNames);
    const base = { id: `d-${r.id}-${channel}`, reportId: r.id, buyerId: b.id, channel, to: addressFor(channel, b), attempts: 0, at, ...(fallbackFor ? { fallbackFor } : {}) };
    return "error" in m ? { ...base, status: "failed", text: "", error: `Held back: ${m.error}` } : { ...base, status: "queued", text: m.text };
  });
}

/** Adds deliveries for a report that has just been approved or auto-sent. Never duplicates. */
export function enqueueReport(s: Pick<AppData, "reports" | "buyers" | "orders" | "vendors" | "delivery">, reportId: string, at: string): DeliveryState {
  const r = s.reports.find((x) => x.id === reportId), b = r && s.buyers.find((x) => x.id === r.buyerId), o = r && s.orders.find((x) => x.id === r.orderId);
  if (!r || !b || !o || r.status !== "sent") return s.delivery;
  const have = new Set(s.delivery.items.map((d) => d.id));
  const fresh = planDeliveries(r, b, o, s.delivery.prefs[b.id] ?? ["email"], s.vendors.map((v) => v.name), at).filter((d) => !have.has(d.id));
  return fresh.length ? { ...s.delivery, items: [...fresh, ...s.delivery.items] } : s.delivery;
}

/** One step of the fake provider: queued goes out, sent is delivered, a missing address fails. */
export function advance(s: Pick<AppData, "reports" | "buyers" | "orders" | "vendors" | "delivery">, at: string): DeliveryState {
  let items = s.delivery.items.map((d): Delivery => {
    if (d.status === "sent") return { ...d, status: "delivered", at };
    if (d.status !== "queued") return d;
    return d.to ? { ...d, status: "sent", attempts: d.attempts + 1, at, error: undefined } : { ...d, status: "failed", attempts: d.attempts + 1, at, error: `No ${d.channel === "email" ? "email address" : d.channel === "portal" ? "active portal" : "phone number"} on file` };
  });
  // F-NTF-04: a failed WhatsApp or SMS falls back to email, once.
  for (const d of items.filter((x) => x.status === "failed" && (x.channel === "whatsapp" || x.channel === "sms"))) {
    const r = s.reports.find((x) => x.id === d.reportId), b = s.buyers.find((x) => x.id === d.buyerId), o = r && s.orders.find((x) => x.id === r.orderId);
    if (!r || !b || !o || items.some((x) => x.id === `d-${r.id}-email`)) continue;
    if (addressFor("email", b)) items = [...planDeliveries(r, b, o, ["email"], s.vendors.map((v) => v.name), at, d.channel), ...items];
  }
  return { ...s.delivery, items };
}
export const inFlight = (d: DeliveryState) => d.items.some((x) => x.status === "queued" || x.status === "sent");

/** For the demo history: reports that were already sent get delivered copies. */
export function seedDelivery(s: Pick<AppData, "reports" | "buyers" | "orders" | "vendors">, at: string): DeliveryState {
  let d: DeliveryState = { prefs: defaultPrefs(s.buyers), items: [] };
  for (const r of s.reports.filter((x) => x.status === "sent")) d = enqueueReport({ ...s, delivery: d }, r.id, at);
  for (let i = 0; i < 4; i++) d = advance({ ...s, delivery: d }, at);
  return d;
}

// ------------------------------------------------------------ what the customer sees

export interface BuyerView {
  code: string; poNo: string; product: string; quantity: number; status: Order["status"]; percent: number;
  promisedShipDate: string | null; stages: { name: string; pct: number }[]; updates: { at: string; text: string }[];
}
/**
 * The buyer projection (rule 2): an allow-list. No vendor, worker, assignee, price or payment data goes in,
 * and timeline text is taken only from events that are buyer-safe.
 */
export function buyerView(o: Order, reports: Report[]): BuyerView {
  const stages = templateById(o.templateId).stages.map((st) => {
    const total = o.lots.reduce((t, l) => t + l.quantity, 0);
    const done = o.lots.reduce((t, l) => { const x = l.stages.find((y) => y.code === st.code); return t + (!x ? 0 : x.status === "done" ? l.quantity : x.qtyIn ? l.quantity * ((x.qtyDone + x.qtyRejected) / x.qtyIn) : 0); }, 0);
    return { name: stageName(st.code), pct: total ? Math.round((done / total) * 100) : 0 };
  });
  return {
    code: o.code, poNo: o.buyerPoNo, product: o.description, quantity: o.quantity, status: o.status, percent: producedPct(o),
    promisedShipDate: o.promisedShipDate, stages,
    updates: reports.filter((r) => r.orderId === o.id && r.status === "sent").map((r) => ({ at: r.createdAt, text: r.trigger })).sort((a, b) => b.at.localeCompare(a.at)),
  };
}

/**
 * Send-it-yourself links, for when nothing is linked or a customer wants it from your own phone.
 * No account, key or cost: they just open Gmail, the mail app or WhatsApp with the message filled in.
 */
export function manualLinks(channel: Channel, to: string, text: string): { label: string; href: string }[] {
  const subject = text.split("\n")[0]!.slice(0, 90) || "Update on your order";
  if (channel === "email" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    const q = `to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    return [{ label: "Open in Gmail", href: `https://mail.google.com/mail/?view=cm&fs=1&${q}` }, { label: "Mail app", href: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}` }];
  }
  const digits = to.replace(/\D/g, "");
  if (channel === "whatsapp" && digits.length >= 8) return [{ label: "Open in WhatsApp", href: `https://wa.me/${digits}?text=${encodeURIComponent(text)}` }];
  return [];
}
