"use client";

import { X } from "lucide-react";
import { useId, useState } from "react";

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
export const isEmail = (s: string) => EMAIL.test(s) && s.length <= 254;

/** Addresses as chips. Press Enter, comma or space, or leave the box, to add one; a wrong one says so instead of disappearing. */
export function Recipients({ label, value, onChange, placeholder, hint }: { label: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; hint?: string }) {
  const id = useId();
  const [text, setText] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const take = (raw: string) => {
    const parts = raw.split(/[\s,;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return true;
    const wrong = parts.find((p) => !isEmail(p));
    if (wrong) { setBad(`"${wrong.slice(0, 40)}" doesn't look like an email address.`); return false; }
    setBad(null); onChange([...new Set([...value, ...parts])]); setText(""); return true;
  };
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">{label}</label>
      <div className={`flex min-h-[46px] flex-wrap items-center gap-1.5 rounded-[14px] border bg-white/70 px-2.5 py-1.5 dark:bg-white/5 ${bad ? "border-danger" : "border-field"}`}>
        {value.map((v) => (
          <span key={v} className="inline-flex max-w-full items-center gap-1 rounded-full bg-sunken py-1 pr-1 pl-3 text-[13px]"><span className="truncate">{v}</span>
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))} className="grid h-6 w-6 place-items-center rounded-full hover:bg-surface"><X size={13} aria-hidden /></button></span>
        ))}
        <input id={id} value={text} type="email" inputMode="email" autoComplete="off" placeholder={value.length ? "" : placeholder} aria-invalid={!!bad} aria-describedby={`${id}-n`}
          onChange={(e) => { const v = e.target.value; if (/[,;\s]$/.test(v)) { if (take(v)) return; } setText(v); }}
          onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) { e.preventDefault(); take(text); } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1)); }}
          onBlur={() => { if (text.trim()) take(text); }}
          className="min-w-[160px] flex-1 bg-transparent py-1 text-[14px] outline-none" />
      </div>
      <p id={`${id}-n`} className={`mt-1 text-[13px] ${bad ? "text-danger-ink" : "text-muted"}`}>{bad ?? hint ?? ""}</p>
    </div>
  );
}
