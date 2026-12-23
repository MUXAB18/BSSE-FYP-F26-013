import { DEFAULT_REGIONAL, type Regional } from "./regional";
import type { Currency } from "./types";

let cfg: Regional = DEFAULT_REGIONAL;
/** Set once by the app shell from the saved choices. Every formatter below reads it when it runs. */
export const setRegional = (r: Regional) => { cfg = r; };
export const getRegional = () => cfg;

const parse = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const dayUs = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const weekdayUs = new Intl.DateTimeFormat("en-US", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const two = (n: number) => String(n).padStart(2, "0");

export const num = (n: number) => n.toLocaleString(cfg.number);
function short(iso: string) {
  const d = parse(iso);
  switch (cfg.date) {
    case "MMM d": return dayUs.format(d);
    case "dd/mm": return `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}`;
    case "mm/dd": return `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())}`;
    default: return day.format(d);
  }
}
export const fmtDate = (iso: string | null) => (iso ? short(iso) : "Not set");
/** A date with its year, in the chosen style: "14 Aug 2027", "08/14/2027". */
export function fmtFull(iso: string) {
  const d = parse(iso), y = d.getUTCFullYear();
  switch (cfg.date) {
    case "MMM d": return `${dayUs.format(d)}, ${y}`;
    case "dd/mm": return `${short(iso)}/${y}`;
    case "mm/dd": return `${short(iso)}/${y}`;
    default: return `${day.format(d)} ${y}`;
  }
}
export const fmtLongDate = (iso: string) => (cfg.date === "MMM d" || cfg.date === "mm/dd" ? weekdayUs : weekday).format(parse(iso));
/** "14:30" or "2:30 pm", whichever the person chose. */
export function fmtTime(hhmm: string) {
  if (cfg.time === "24h") return hhmm;
  const h = Number(hhmm.slice(0, 2));
  return `${h % 12 || 12}:${hhmm.slice(3, 5)} ${h < 12 ? "am" : "pm"}`;
}
export const fmtDateTime = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso.slice(11, 16))}`;

export function fmtRange(a: string, b: string) {
  if (a === b) return fmtDate(a);
  if (cfg.date === "d MMM") {
    const [d1, m1] = day.format(parse(a)).split(" ");
    const [d2, m2] = day.format(parse(b)).split(" ");
    return m1 === m2 ? `${d1}–${d2} ${m2}` : `${d1} ${m1} – ${d2} ${m2}`;
  }
  if (cfg.date === "MMM d") {
    const [m1, d1] = dayUs.format(parse(a)).split(" ");
    const [m2, d2] = dayUs.format(parse(b)).split(" ");
    return m1 === m2 ? `${m1} ${d1}–${d2}` : `${m1} ${d1} – ${m2} ${d2}`;
  }
  return `${fmtDate(a)} – ${fmtDate(b)}`;
}

/** The names of the seven weekdays starting on the day the week starts. */
export const weekdayNames = () => { const all = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]; return [...all.slice(cfg.weekStart), ...all.slice(0, cfg.weekStart)]; };
/** The first day of the week that contains `iso`. */
export const startOfWeek = (iso: string) => addDays(iso, -((parse(iso).getUTCDay() - cfg.weekStart + 7) % 7));

export function money(minor: number, currency: Currency) {
  return new Intl.NumberFormat(cfg.number, {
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
