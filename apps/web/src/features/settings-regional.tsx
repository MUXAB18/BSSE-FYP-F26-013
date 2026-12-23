"use client";

import { Panel } from "@/components/ui";
import { TODAY } from "@/lib/demo/catalog";
import { fmtDate, fmtLongDate, fmtRange, fmtTime, money, num, addDays } from "@/lib/format";
import { DATE_STYLES, DEFAULT_REGIONAL, NUMBER_STYLES, WEEK_STARTS, type Regional } from "@/lib/regional";
import { useRegional } from "@/lib/settings";
import { Button } from "@/components/ui";
import { Choice, Note } from "./settings-ui";

/** How dates, times, numbers and money are written, and which day the week starts on. */
export function RegionalSettings() {
  const [r, setR] = useRegional();
  const put = <K extends keyof Regional>(k: K) => (v: string) => setR({ ...r, [k]: (k === "weekStart" ? Number(v) : v) as Regional[K] });
  const rows: [string, string][] = [["A date", fmtDate(TODAY)], ["A long date", fmtLongDate(TODAY)], ["A time", fmtTime("14:30")], ["A date range", fmtRange(TODAY, addDays(TODAY, 4))], ["A large number", num(1234567)], ["An amount", money(1234500, r.currency)]];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-2">
      <Panel title="Date format" sub="Used for ship dates, due dates and everything on the calendar.">
        <Choice name="Date format" value={r.date} onChange={put("date")} items={DATE_STYLES.map(([k, ex]) => [k, ex, k === "d MMM" || k === "MMM d" ? "With the month name" : "Numbers only"] as const)} />
      </Panel>
      <Panel title="Time format" sub="For times on messages and the activity feed.">
        <Choice name="Time format" value={r.time} onChange={put("time")} items={[["24h", "24 hour", "14:30"], ["12h", "12 hour", "2:30 pm"]]} />
      </Panel>
      <Panel title="Number format" sub="How thousands are separated.">
        <Choice name="Number format" value={r.number} onChange={put("number")} items={NUMBER_STYLES.map(([k, ex]) => [k, ex, { "en-US": "Comma", "de-DE": "Full stop", "fr-FR": "Space", "en-IN": "Lakh style" }[k]] as const)} />
      </Panel>
      <Panel title="Week starts on" sub="Changes the calendar, the Home week and the week view.">
        <Choice name="Week starts on" cols={3} value={String(r.weekStart)} onChange={put("weekStart")} items={WEEK_STARTS.map(([k, l]) => [String(k), l, k === 1 ? "Most offices" : k === 0 ? "Common in the US" : "Common in the Gulf"] as const)} />
      </Panel>
      <Panel title="Currency for new orders and leads" sub="The first choice in the list. You can still pick another each time.">
        <Choice name="Default currency" cols={3} value={r.currency} onChange={put("currency")} items={[["USD", "US dollar", "USD"], ["EUR", "Euro", "EUR"], ["GBP", "Pound", "GBP"]]} />
      </Panel>
      <Panel title="How it looks now">
        <dl className="space-y-2">{rows.map(([k, v]) => <div key={k} className="flex items-baseline justify-between gap-4 rounded-[14px] bg-sunken px-4 py-2.5"><dt className="text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}</dl>
        <Button className="mt-4" onClick={() => setR(DEFAULT_REGIONAL)}>Use the standard formats</Button>
        <Note>Saved in this browser. Reports sent to buyers keep their own wording.</Note>
      </Panel>
    </div>
  );
}
