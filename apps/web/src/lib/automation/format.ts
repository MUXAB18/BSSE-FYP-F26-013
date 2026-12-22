/** Small formatting helpers for the automation screens. All take real values from the API and never invent any. */
export const dash = "–";
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return dash;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.round(s - m * 60)} s`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m - h * 60} min` : `${Math.floor(h / 24)} d ${h - Math.floor(h / 24) * 24} h`;
}
export const percent = (r: number | null | undefined) => (r === null || r === undefined ? dash : `${Math.round(r * 1000) / 10}%`);
export const count = (n: number | null | undefined) => (n === null || n === undefined ? dash : n.toLocaleString("en-GB"));

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const SHORT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
export const dateTime = (iso: string | null | undefined) => (iso ? `${DATE.format(new Date(iso))}, ${TIME.format(new Date(iso))}` : dash);
export const shortDateTime = (iso: string | null | undefined) => (iso ? SHORT.format(new Date(iso)) : dash);

/** "3 min ago" / "in 2 h". `now` is passed in so the result is testable. */
export function relative(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return dash;
  const diff = new Date(iso).getTime() - now, abs = Math.abs(diff);
  const unit = abs < 60_000 ? [Math.round(abs / 1000), "s"] : abs < 3_600_000 ? [Math.round(abs / 60_000), "min"] : abs < 86_400_000 ? [Math.round(abs / 3_600_000), "h"] : [Math.round(abs / 86_400_000), "d"];
  if (abs < 5000) return "just now";
  return diff < 0 ? `${unit[0]} ${unit[1]} ago` : `in ${unit[0]} ${unit[1]}`;
}
export const shortId = (id: string | null | undefined) => (id ? id.slice(0, 8) : dash);
/** "workflow.publish" → "Workflow · publish" */
export const actionLabel = (a: string) => { const [d, ...rest] = a.split("."); return rest.length ? `${d[0].toUpperCase()}${d.slice(1)} · ${rest.join(" ").replace(/_/g, " ")}` : a; };
export const titleCase = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** ISO date 'n' days back from today at local midnight, for the date filters. */
export const startOfDayIso = (yyyyMmDd: string) => new Date(`${yyyyMmDd}T00:00:00`).toISOString();
export const endOfDayIso = (yyyyMmDd: string) => new Date(new Date(`${yyyyMmDd}T00:00:00`).getTime() + 86_400_000).toISOString();

export interface DayPoint { day: string; total: number; completed: number; failed: number }
/** One point per calendar day (UTC) between two instants, with zeros for the quiet days, so a chart axis has no gaps. */
export function fillDays(points: DayPoint[], from: string, to: string): DayPoint[] {
  const by = new Map(points.map((p) => [p.day, p]));
  const out: DayPoint[] = [];
  const end = new Date(to.slice(0, 10) + "T00:00:00Z");
  for (let d = new Date(from.slice(0, 10) + "T00:00:00Z"); d <= end && out.length < 400; d = new Date(d.getTime() + 86_400_000)) {
    const key = d.toISOString().slice(0, 10);
    out.push(by.get(key) ?? { day: key, total: 0, completed: 0, failed: 0 });
  }
  return out;
}

