import type { Currency } from "./types";

const parse = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

export const num = (n: number) => n.toLocaleString("en-US");
export const fmtDate = (iso: string | null) => (iso ? day.format(parse(iso)) : "Not set");
export const fmtLongDate = (iso: string) => weekday.format(parse(iso));
export const fmtDateTime = (iso: string) => `${fmtDate(iso)}, ${iso.slice(11, 16)}`;

export function fmtRange(a: string, b: string) {
  if (a === b) return fmtDate(a);
  const [d1, m1] = day.format(parse(a)).split(" ");
  const [d2, m2] = day.format(parse(b)).split(" ");
  return m1 === m2 ? `${d1}–${d2} ${m2}` : `${d1} ${m1} – ${d2} ${m2}`;
}

export function money(minor: number, currency: Currency) {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency, maximumFractionDigits: minor % 100 ? 2 : 0,
    minimumFractionDigits: minor % 100 ? 2 : 0,
  }).format(minor / 100);
}

export function addDays(iso: string, n: number) {
  const d = parse(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const diffDays = (from: string, to: string) =>
  Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000);
export const isSunday = (iso: string) => parse(iso).getUTCDay() === 0;
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
