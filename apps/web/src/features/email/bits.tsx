"use client";

import type { EmailIssue } from "@exora/shared";
import { CircleAlert, CircleCheck, LoaderCircle, Lock, Mail } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Button, Field } from "@/components/ui";
import { api } from "@/lib/automation/api";
import { useEmailSession } from "@/lib/email/session";
import { problemText } from "@/lib/email/use";

/** Small, plain logos. They are our own simple marks, not the providers' trademarks. */
export function ProviderLogo({ provider, size = 44 }: { provider: string; size?: number }) {
  if (provider === "gmail") return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="Gmail" className="shrink-0">
      <rect x="4" y="9" width="40" height="30" rx="6" fill="#fff" stroke="#e5e7eb" />
      <path d="M7 14l17 13 17-13" fill="none" stroke="#ea4335" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7 13v22" stroke="#4285f4" strokeWidth="4.5" strokeLinecap="round" /><path d="M41 13v22" stroke="#34a853" strokeWidth="4.5" strokeLinecap="round" />
    </svg>
  );
  if (provider === "outlook") return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="Outlook" className="shrink-0">
      <rect x="4" y="9" width="40" height="30" rx="6" fill="#0f6cbd" />
      <path d="M8 15l16 12 16-12" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" opacity=".9" />
      <ellipse cx="17" cy="27" rx="6.4" ry="7.4" fill="#fff" /><ellipse cx="17" cy="27" rx="3.2" ry="4.2" fill="#0f6cbd" />
    </svg>
  );
  return <span className="grid shrink-0 place-items-center rounded-[14px] bg-sunken" style={{ width: size, height: size }}><Mail size={size / 2} aria-hidden /></span>;
}

/** One plain sentence about what went wrong, and a button for what to do next. */
export function IssueNote({ issue, onAction, busy, compact }: { issue: EmailIssue; onAction?: () => void; busy?: boolean; compact?: boolean }) {
  const doable = issue.action !== "none" && issue.action !== "wait" && !!onAction;
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[18px] bg-warn-soft text-warn-ink ${compact ? "p-3" : "p-4"}`}>
      <CircleAlert size={18} aria-hidden className="shrink-0" />
      <p className="min-w-0 flex-1 text-[14px] leading-snug">{issue.message}</p>
      {doable && <Button variant="secondary" disabled={busy} onClick={onAction}>{busy && <LoaderCircle size={15} className="animate-spin" aria-hidden />}{issue.actionLabel ?? "Fix this"}</Button>}
    </div>
  );
}

export function Success({ children }: { children: ReactNode }) {
  return <p role="status" className="flex items-start gap-2 rounded-[18px] bg-ok-soft p-4 text-[14px] leading-snug text-ok-ink"><CircleCheck size={18} aria-hidden className="mt-px shrink-0" /><span>{children}</span></p>;
}
export function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="flex items-start gap-2 rounded-[18px] bg-danger-soft p-4 text-[14px] leading-snug text-danger-ink"><CircleAlert size={18} aria-hidden className="mt-px shrink-0" /><span>{children}</span></p>;
}

function Card({ icon, title, children }: { icon?: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-md rounded-card bg-surface p-8 text-center">
      <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-sunken">{icon ?? <Mail size={22} aria-hidden />}</span>
      <h2 className="mt-4 text-lg font-semibold">{title}</h2>
      <div className="mt-1 text-[14px] text-muted">{children}</div>
    </div>
  );
}

/** Opens the email screens only for someone who is signed in to a company and may use email; otherwise says why, in plain words. */
export function EmailGate({ children }: { children: ReactNode }) {
  const { state, can, retry } = useEmailSession();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (state.phase === "loading") return <p className="text-muted" aria-busy>Loading…</p>;
  if (state.phase === "signed-out") return (
    <Card title="Sign in to use email" icon={<Lock size={22} aria-hidden />}>
      <p>Email works with your Exora account. The demo workspace shows sample data and is not connected to a real account, so it cannot send email.</p>
      <div className="mt-5 flex justify-center gap-2"><Link href="/sign-in" className="inline-flex min-h-[46px] items-center rounded-full bg-primary px-6 text-[14px] font-semibold text-on-primary hover:bg-primary-hover">Sign in</Link></div>
    </Card>
  );
  if (state.phase === "unreachable") return <Card title="We couldn't load your email"><p>{state.message}</p><div className="mt-5"><Button variant="primary" onClick={retry}>Try again</Button></div></Card>;
  if (state.phase === "no-company") return (
    <Card title="Set up your company first">
      <p>Email is sent on behalf of your company. Tell us its name to get started.</p>
      <form className="mt-5 space-y-3 text-left" onSubmit={(e) => { e.preventDefault(); setBusy(true); setErr(null); api.post("/auth/onboard", { orgName: name.trim() }).then(retry).catch((x) => setErr(problemText(x))).finally(() => setBusy(false)); }}>
        <Field label="Company name">{(p) => <input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required placeholder="For example, Musab Industries" />}</Field>
        {err && <Problem>{err}</Problem>}
        <Button variant="primary" type="submit" disabled={busy || !name.trim()} className="w-full">{busy ? "Setting up…" : "Continue"}</Button>
      </form>
    </Card>
  );
  if (!can("email.read")) return <Card title="Email is for owners and managers" icon={<Lock size={22} aria-hidden />}><p>Your role in {state.orgName} does not include email. Ask your company owner if you need it.</p></Card>;
  return <>{children}</>;
}
