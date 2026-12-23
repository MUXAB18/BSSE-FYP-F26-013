import type { ReactNode } from "react";

const TONE = { ok: "bg-ok-soft text-ok-ink", warn: "bg-warn-soft text-warn-ink", danger: "bg-danger-soft text-danger-ink", muted: "bg-sunken text-muted" } as const;

/** Small bars at the bottom right of a tile. The last bar is dark, like the dashboard tiles. */
export function Spark({ values }: { values: number[] }) {
  const top = Math.max(1, ...values);
  return <span aria-hidden className="flex h-9 shrink-0 items-end gap-[3px] max-sm:hidden">{values.map((v, i) => <span key={i} className={`w-[5px] rounded-full ${i === values.length - 1 ? "bg-primary" : "bg-fg/20"}`} style={{ height: `${Math.max(12, (v / top) * 100)}%` }} />)}</span>;
}

/** One headline number with a short note under it. Used at the top of Insights and Production so the pages read the same way. */
export function Tile({ label, value, chip, tone = "muted", spark }: { label: ReactNode; value: string; chip?: string; tone?: keyof typeof TONE; spark?: number[] }) {
  return (
    <div className="flex min-h-[116px] min-w-0 flex-col rounded-card bg-surface p-4">
      <p className="truncate text-[12px] text-muted">{label}</p>
      <div className="mt-auto flex items-end justify-between gap-3 pt-3">
        <div className="min-w-0 flex-1">
          <p className="figure truncate text-[26px] leading-none font-semibold tabular-nums">{value}</p>
          {chip && <p className="mt-2"><span className={`inline-block max-w-full truncate rounded-full px-2.5 py-1 align-top text-xs leading-none font-semibold ${TONE[tone]}`}>{chip}</span></p>}
        </div>
        {spark && <Spark values={spark} />}
      </div>
    </div>
  );
}

/** A titled block of a page: a heading with one line saying what the section is for, then its panels. */
export function Group({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-1"><h2 className="text-[17px] font-semibold tracking-tight">{title}</h2>{sub && <p className="text-[13px] text-muted">{sub}</p>}</header>
      {children}
    </section>
  );
}
