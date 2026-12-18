import type { AppData } from "../types";
import { isOpen } from "./leads";
import { isActive } from "./orders";
import { outstanding } from "./payments";

export type AgendaKind = "shipment" | "payment" | "lead" | "customer";
export interface AgendaItem { key: string; date: string; text: string; detail: string; kind: AgendaKind; href: string; }

/** Everything with a date: ship dates, money due, lead follow-ups and customer tasks. Earliest first. */
export function agendaItems({ orders, leads, buyers }: Pick<AppData, "orders" | "leads" | "buyers">): AgendaItem[] {
  const name = (id: string) => buyers.find((b) => b.id === id)?.name ?? "";
  const items: AgendaItem[] = [
    ...orders.filter((o) => isActive(o) && o.promisedShipDate).map((o) => ({ key: `s-${o.id}`, date: o.promisedShipDate!, text: `${o.code} promised to ship`, detail: name(o.buyerId), kind: "shipment" as const, href: `/orders/${o.id}` })),
    ...orders.filter((o) => isActive(o) || o.status === "shipped").flatMap((o) => o.milestones.filter((m) => m.dueDate && outstanding(m) > 0).map((m) => ({ key: `p-${m.id}`, date: m.dueDate!, text: `${m.label}, ${o.code}`, detail: name(o.buyerId), kind: "payment" as const, href: `/orders/${o.id}?tab=payments` }))),
    ...leads.filter(isOpen).flatMap((l) => l.crm.tasks.filter((t) => !t.done).map((t) => ({ key: `l-${l.id}-${t.id}`, date: t.due, text: t.text, detail: l.company, kind: "lead" as const, href: `/leads?id=${l.id}` }))),
    ...buyers.flatMap((b) => b.crm.tasks.filter((t) => !t.done).map((t) => ({ key: `c-${b.id}-${t.id}`, date: t.due, text: t.text, detail: b.name, kind: "customer" as const, href: `/buyers?id=${b.id}` }))),
  ];
  return items.sort((a, b) => a.date.localeCompare(b.date));
}

const esc = (s: string) => s.replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
/** All-day events in iCalendar format, for Google Calendar, Outlook or a phone. */
export function toIcs(items: AgendaItem[], stamp: string): string {
  const d = (iso: string) => iso.slice(0, 10).replace(/-/g, "");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Exora//Calendar//EN",
    ...items.flatMap((x) => ["BEGIN:VEVENT", `UID:${x.key}@exora`, `DTSTAMP:${d(stamp)}T000000Z`, `DTSTART;VALUE=DATE:${d(x.date)}`, `SUMMARY:${esc(x.text)}`, `DESCRIPTION:${esc(x.detail)}`, "END:VEVENT"]),
    "END:VCALENDAR", ""].join("\r\n");
}
