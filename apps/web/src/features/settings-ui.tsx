"use client";

import { Check } from "lucide-react";
import type { ReactNode } from "react";

/** A row of big, labelled options. Exactly one is chosen. */
export function Choice({ name, value, onChange, items, cols = 2 }: { name: string; value: string; onChange: (v: string) => void; items: readonly (readonly [value: string, label: string, note: string])[]; cols?: 2 | 3 }) {
  return (
    <div role="group" aria-label={name} className={`grid gap-2.5 ${cols === 3 ? "grid-cols-3" : "grid-cols-[minmax(0,1fr)] sm:grid-cols-2"}`}>
      {items.map(([v, label, note]) => {
        const on = value === v;
        return (
          <button key={v} type="button" aria-pressed={on} onClick={() => onChange(v)} className={`relative min-h-[72px] rounded-[20px] bg-sunken p-3.5 text-left transition-colors ${on ? "bg-primary-soft ring-2 ring-primary ring-inset" : "hover:bg-primary-soft"}`}>
            <span className="block pr-5 leading-tight font-semibold">{label}</span><span className="mt-0.5 block text-[12px] leading-snug text-muted sm:text-[13px]">{note}</span>
            {on && <span aria-hidden className="absolute top-3 right-3 grid h-[18px] w-[18px] place-items-center rounded-full bg-primary text-on-primary"><Check size={11} strokeWidth={3.2} /></span>}
          </button>
        );
      })}
    </div>
  );
}

/** An on/off switch with a label and a line of explanation. */
export function Toggle({ label, note, on, onChange }: { label: string; note?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex min-h-14 w-full items-center justify-between gap-4 rounded-[18px] px-3 py-2 text-left transition-colors hover:bg-sunken">
      <span><span className="block font-semibold">{label}</span>{note && <span className="block text-[13px] text-muted">{note}</span>}</span>
      <span aria-hidden className={`h-6 w-10 shrink-0 rounded-full p-0.5 transition-colors ${on ? "bg-primary" : "bg-fg/15"}`}><span className={`block h-5 w-5 rounded-full bg-solid shadow transition-transform ${on ? "translate-x-4" : ""}`} /></span>
    </button>
  );
}

/** Small grey line under a panel title that says what the setting changes and where it is kept. */
export const Note = ({ children }: { children: ReactNode }) => <p className="mt-3 text-[13px] text-muted">{children}</p>;
