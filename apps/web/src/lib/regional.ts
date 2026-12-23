/** Date, time, number and week choices. The defaults are what the app always used. */
export type DateStyle = "d MMM" | "MMM d" | "dd/mm" | "mm/dd";
export interface Regional { date: DateStyle; time: "24h" | "12h"; number: "en-US" | "de-DE" | "fr-FR" | "en-IN"; weekStart: 0 | 1 | 6; currency: "USD" | "EUR" | "GBP" }
export const DEFAULT_REGIONAL: Regional = { date: "d MMM", time: "24h", number: "en-US", weekStart: 1, currency: "USD" };

export const DATE_STYLES: [DateStyle, string][] = [["d MMM", "14 Feb"], ["MMM d", "Feb 14"], ["dd/mm", "14/02"], ["mm/dd", "02/14"]];
export const NUMBER_STYLES: [Regional["number"], string][] = [["en-US", "1,234,567"], ["de-DE", "1.234.567"], ["fr-FR", "1 234 567"], ["en-IN", "12,34,567"]];
export const WEEK_STARTS: [Regional["weekStart"], string][] = [[1, "Monday"], [0, "Sunday"], [6, "Saturday"]];

export const isRegional = (v: unknown): v is Regional => {
  const r = v as Regional | null;
  return !!r && DATE_STYLES.some(([k]) => k === r.date) && (r.time === "24h" || r.time === "12h") && NUMBER_STYLES.some(([k]) => k === r.number)
    && WEEK_STARTS.some(([k]) => k === r.weekStart) && ["USD", "EUR", "GBP"].includes(r.currency);
};
/** Changes when a choice changes, so the page can start again with the new formats. */
export const regionalKey = (r: Regional) => `${r.date}|${r.time}|${r.number}|${r.weekStart}|${r.currency}`;
