"use client";

import { useState } from "react";
import { shortDateTime } from "@/lib/automation/format";

export interface DayPoint { day: string; total: number; completed: number; failed: number }
/** Every calendar day of the period, with 0 where the API reported nothing. The API returns only days that had runs. */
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

/**
 * Executions per day: the solid part completed, the red part failed. Hover or focus a column for its numbers; the full values are in
 * the table under "Show as table". Axis labels are in plain text so they scale with the page.
 */
export function TrendChart({ days }: { days: DayPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const top = Math.max(...days.map((d) => d.total), 1);
  const ceil = top <= 4 ? top : Math.ceil(top / 5) * 5;
  const shown = hover === null ? null : days[hover];
  return (
    <figure>
      <div className="flex h-44 gap-2" onMouseLeave={() => setHover(null)}>
        <div className="flex flex-col justify-between pb-5 text-right text-xs text-muted tabular-nums" aria-hidden>{[ceil, Math.round(ceil / 2), 0].map((t, i) => <span key={i} className="-my-2">{t}</span>)}</div>
        <div className="relative flex-1">
          <div className="absolute inset-x-0 top-0 bottom-5 flex flex-col justify-between" aria-hidden>{[0, 1, 2].map((t) => <div key={t} className="h-px bg-line" />)}</div>
          <div className="absolute inset-0 flex">
            {days.map((d, i) => {
              const h = (d.total / ceil) * 100, f = d.total ? (d.failed / d.total) * 100 : 0;
              return (
                <button key={d.day} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                  aria-label={`${d.day}: ${d.total} runs, ${d.completed} completed, ${d.failed} failed`} className="flex h-full min-w-0 flex-1 cursor-default flex-col justify-end rounded-sm">
                  <span className="flex min-h-0 flex-1 items-end justify-center">
                    <span className="flex w-[62%] max-w-5 flex-col justify-end overflow-hidden rounded-t-[4px] bg-chart-1" style={{ height: `${h}%`, minHeight: d.total ? 3 : 0 }}>
                      {f > 0 && <span className="w-full bg-danger" style={{ height: `${f}%`, minHeight: 2 }} />}
                    </span>
                  </span>
                  <span className="h-5 pt-1 text-center text-[11px] text-muted tabular-nums">{days.length <= 10 || i % Math.ceil(days.length / 8) === 0 ? d.day.slice(8) : ""}</span>
                </button>
              );
            })}
          </div>
          {shown && hover !== null && (
            <div role="status" className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 rounded-field bg-solid px-2.5 py-1.5 text-center shadow-float" style={{ left: `${Math.min(88, Math.max(12, ((hover + 0.5) / days.length) * 100))}%` }}>
              <span className="block text-xs font-semibold whitespace-nowrap">{shortDateTime(shown.day + "T00:00:00").split(",")[0]}</span>
              <span className="block text-xs whitespace-nowrap text-muted">{shown.total} runs · {shown.failed} failed</span>
            </div>
          )}
        </div>
      </div>
      <figcaption className="mt-2 flex items-center gap-4 text-[12px] text-muted"><span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-chart-1" />Completed or other</span><span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-danger" />Failed</span></figcaption>
      <details className="mt-2 text-[13px]"><summary className="w-fit text-muted hover:text-fg">Show as table</summary>
        <table className="mt-2 w-full"><thead><tr><th className="th px-0!">Day</th><th className="th text-right!">Runs</th><th className="th text-right!">Completed</th><th className="th text-right!">Failed</th></tr></thead>
          <tbody>{days.filter((d) => d.total).map((d) => <tr key={d.day}><td className="border-t border-line py-1">{d.day}</td><td className="border-t border-line py-1 text-right">{d.total}</td><td className="border-t border-line py-1 text-right">{d.completed}</td><td className="border-t border-line py-1 text-right">{d.failed}</td></tr>)}</tbody></table>
      </details>
    </figure>
  );
}

export interface Part { label: string; value: number; className: string }
/** One bar split into parts, with a legend that carries the exact numbers. For "how did the runs end". */
export function SplitBar({ parts, empty }: { parts: Part[]; empty: string }) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (!total) return <p className="text-[13px] text-muted">{empty}</p>;
  return (
    <div>
      <div role="img" aria-label={parts.filter((p) => p.value).map((p) => `${p.label} ${p.value}`).join(", ")} className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full">
        {parts.filter((p) => p.value).map((p) => <span key={p.label} className={p.className} style={{ width: `${(p.value / total) * 100}%` }} />)}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[13px]">
        {parts.map((p) => <li key={p.label} className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-2"><i className={`h-2.5 w-2.5 shrink-0 rounded-sm ${p.className}`} /><span className="truncate">{p.label}</span></span><span className="tabular-nums">{p.value} <span className="text-muted">({Math.round((p.value / total) * 100)}%)</span></span></li>)}
      </ul>
    </div>
  );
}
