"use client";

import { EXPORTER_TYPES, EXPORTER_TYPE_LABELS, type ExporterType } from "@exora/shared";
import { useState, type FormEvent } from "react";
import { Button, Field } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";

const NUMBERS = [
  ["usualOrderQty", "Usual order size (pieces)", 1], ["largestOrderQty", "Largest order you can take (pieces)", 1],
  ["buyerCount", "How many buyers do you have?", 0], ["workshopCount", "How many outside workshops do you use?", 0],
] as const;

/** Asked once, when an account has no company yet: the answers set up its production steps and large-order warning. */
export function CompanySetup({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = { orgName: String(f.get("orgName")).trim(), exporterType: f.get("exporterType") as ExporterType };
    for (const [key] of NUMBERS) { const v = String(f.get(key) ?? "").trim(); if (v) body[key] = Number(v); }
    setBusy(true); setError(null);
    try { await api.post("/auth/onboard", body); onDone(); }
    catch (x) { setError(x instanceof ApiError ? [x.message, ...x.problems].join(". ") : "Could not create the company."); setBusy(false); }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="mt-5 space-y-3 text-left">
      <Field label="Company name">{(p) => <input {...p} name="orgName" required minLength={2} maxLength={120} autoComplete="organization" />}</Field>
      <Field label="What do you export?">{(p) => (
        <select {...p} name="exporterType" required defaultValue="">
          <option value="" disabled>Choose one</option>
          {EXPORTER_TYPES.map((t) => <option key={t} value={t}>{EXPORTER_TYPE_LABELS[t]}</option>)}
        </select>)}</Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {NUMBERS.map(([key, label, min]) => <Field key={key} label={label}>{(p) => <input {...p} name={key} type="number" inputMode="numeric" min={min} step={1} placeholder="Optional" />}</Field>)}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger-ink">{error}</p>}
      <Button type="submit" variant="primary" disabled={busy}>{busy ? "Setting up…" : "Create my company"}</Button>
    </form>
  );
}
