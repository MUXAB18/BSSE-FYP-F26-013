"use client";

import { BadgeCheck, Building2, Eye, EyeOff, GitBranch, Loader2, Lock, Mail, Send, User, Zap, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useSession } from "@/lib/automation/session";

type Mode = "in" | "up";
type Fields = { name: string; orgName: string; email: string; password: string };
const EMPTY: Fields = { name: "", orgName: "", email: "", password: "" };

const STEPS: { Icon: LucideIcon; kind: string; title: string; note: string }[] = [
  { Icon: Zap, kind: "Trigger", title: "Order confirmed", note: "Starts when a buyer's order is confirmed" },
  { Icon: GitBranch, kind: "Condition", title: "Deposit paid?", note: "Checks the payment milestone" },
  { Icon: BadgeCheck, kind: "Approval", title: "Manager approves", note: "A person says yes before anything goes out" },
  { Icon: Send, kind: "Action", title: "Send customer update", note: "Email or WhatsApp, with the order details" },
];

const input = "w-full min-h-[46px] rounded-full border border-fg/15 bg-white/70 py-2 pr-4 pl-11 text-[14px] outline-none placeholder:text-muted/70 focus:border-fg/40 dark:border-line dark:bg-white/6";

function Row({ id, label, Icon, error, children }: { id: string; label: string; Icon: LucideIcon; error?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[12px] text-muted">{label}</label>
      <div className="relative"><Icon size={16} aria-hidden className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />{children}</div>
      {error && <p id={`${id}-e`} role="alert" className="mt-1.5 px-3 text-[12px] text-danger-ink">{error}</p>}
    </div>
  );
}

/**
 * The automation console's own sign-in, at /automation. Its email and password are not the Exora app's: they sign in to the API as a
 * password account, with cookies that belong to this console only. Creating an account makes a new company (shown only when the server allows it).
 */
export function AutomationSignIn() {
  const { retry } = useSession();
  const [mode, setMode] = useState<Mode>("in");
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<Fields>(EMPTY);
  const [er, setEr] = useState<Partial<Record<keyof Fields | "form", string>>>({});
  const [show, setShow] = useState(false);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/automation/account", { cache: "no-store" }).then((r) => r.json()).then((j: { open?: boolean }) => { if (live) setOpen(!!j.open); }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement>) => { setF({ ...f, [k]: e.target.value }); if (er[k]) setEr({ ...er, [k]: undefined }); };
  const pick = (m: Mode) => { setMode(m); setEr({}); setOffline(false); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const x: typeof er = {};
    if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) x.email = "Enter your email address.";
    if (!f.password) x.password = "Enter your password.";
    else if (mode === "up" && f.password.length < 10) x.password = "Use at least 10 characters.";
    if (mode === "up") { if (!f.name.trim()) x.name = "Enter your name."; if (f.orgName.trim().length < 2) x.orgName = "Enter your company name."; }
    setEr(x);
    if (Object.keys(x).length) return;
    setBusy(true); setOffline(false);
    try {
      const res = await fetch(mode === "in" ? "/api/automation/session" : "/api/automation/account", {
        method: "POST", headers: { "content-type": "application/json", "x-exora-client": "web" },
        body: JSON.stringify(mode === "in" ? { email: f.email.trim(), password: f.password, keep } : { name: f.name.trim(), orgName: f.orgName.trim(), email: f.email.trim(), password: f.password }),
      });
      if (res.ok) { retry(); return; }
      const j = (await res.json().catch(() => ({}))) as { error?: string; errors?: Record<string, string>; offline?: boolean };
      setOffline(!!j.offline);
      setEr(j.errors ?? { form: j.error ?? "Sign in failed. Try again." });
    } catch { setOffline(true); setEr({ form: "Cannot reach the Exora server. Start the API and try again." }); }
    setBusy(false);
  };

  const signingIn = mode === "in";
  return (
    <main className="relative min-h-dvh overflow-hidden px-5 py-8 sm:px-10">
      <p className="flex items-center gap-2.5 text-[14px] font-semibold"><span className="relative grid h-9 w-9 place-items-center rounded-[12px] bg-primary text-[16px] font-extrabold text-on-primary shadow-float">E<span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent" /></span>Exora <span className="font-medium text-muted">Automation</span></p>
      <div className="mx-auto mt-6 grid max-w-[1040px] items-center gap-10 lg:mt-[7dvh] lg:grid-cols-[400px_minmax(0,1fr)] lg:gap-14">
        <form noValidate onSubmit={(e) => void submit(e)} aria-busy={busy} className="glass-strong rounded-card w-full max-w-[420px] space-y-4 p-7 max-lg:mx-auto">
          {open && (
            <div role="group" aria-label="Sign in or create an account" className="grid grid-cols-2 gap-1 rounded-full bg-sunken p-1 text-[13px] font-semibold">
              {(["in", "up"] as const).map((m) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => pick(m)} className={`min-h-9 rounded-full transition-colors ${mode === m ? "bg-solid shadow-sm" : "text-muted hover:text-fg"}`}>{m === "in" ? "Sign in" : "Create account"}</button>)}
            </div>
          )}
          <div>
            <h1 className="text-[28px] leading-tight font-semibold tracking-tight">{signingIn ? "Sign in to Automation" : "Create an automation account"}</h1>
            <p className="mt-1 text-[14px] text-muted">{signingIn ? "Workflows, runs and the queue for your company. This sign-in is separate from the Exora app." : "You become the owner of a new company. To join an existing one, ask its owner for an invite."}</p>
          </div>
          {!signingIn && <>
            <Row id="au-name" label="Your name" Icon={User} error={er.name}><input id="au-name" autoComplete="name" value={f.name} onChange={set("name")} aria-invalid={!!er.name} aria-describedby={er.name ? "au-name-e" : undefined} placeholder="Full name" className={input} /></Row>
            <Row id="au-org" label="Company" Icon={Building2} error={er.orgName}><input id="au-org" autoComplete="organization" value={f.orgName} onChange={set("orgName")} aria-invalid={!!er.orgName} aria-describedby={er.orgName ? "au-org-e" : undefined} placeholder="Company name" className={input} /></Row>
          </>}
          <Row id="au-email" label={signingIn ? "Automation email" : "Email"} Icon={Mail} error={er.email}><input id="au-email" type="email" autoComplete="email" autoFocus value={f.email} onChange={set("email")} aria-invalid={!!er.email} aria-describedby={er.email ? "au-email-e" : undefined} placeholder="you@company.com" className={input} /></Row>
          <Row id="au-pw" label="Password" Icon={Lock} error={er.password}>
            <input id="au-pw" type={show ? "text" : "password"} autoComplete={signingIn ? "current-password" : "new-password"} value={f.password} onChange={set("password")} aria-invalid={!!er.password} aria-describedby={er.password ? "au-pw-e" : undefined} placeholder={signingIn ? "Your password" : "At least 10 characters"} className={`${input} pr-24!`} />
            <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"} className="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-1 rounded-full px-2 py-1 text-[12px] text-muted hover:text-fg">{show ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}{show ? "Hide" : "Show"}</button>
          </Row>
          {signingIn && (
            <label className="flex cursor-pointer items-center gap-2 text-[13px]"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="peer sr-only" /><span aria-hidden className="grid h-[18px] w-[18px] place-items-center rounded-[6px] border border-fg/30 bg-white/70 text-transparent peer-checked:border-primary peer-checked:bg-primary peer-checked:text-on-primary peer-focus-visible:ring-2 peer-focus-visible:ring-fg/40 dark:bg-white/6">✓</span>Keep me signed in on this device</label>
          )}
          {er.form && <p role="alert" className="rounded-[14px] bg-danger-soft px-3 py-2.5 text-[13px] text-danger-ink">{er.form}{offline ? " The automation console needs the API to be running." : ""}</p>}
          <button type="submit" disabled={busy} className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-primary text-[15px] font-semibold text-on-primary shadow-float transition-transform enabled:hover:-translate-y-px disabled:opacity-80">{busy ? <><Loader2 size={16} className="animate-spin" aria-hidden />{signingIn ? "Signing in" : "Creating account"}</> : signingIn ? "Sign in" : "Create account"}</button>
          {!open && signingIn && <p className="text-center text-[12px] text-muted">New here? Ask your company owner to invite you.</p>}
          <p className="border-t border-line pt-4 text-center text-[13px] text-muted">Looking for the Exora app? <Link href="/login" className="font-semibold text-fg hover:underline">Sign in there</Link></p>
        </form>

        <div aria-hidden className="relative hidden max-w-[520px] lg:block">
          <div className="rounded-card bg-surface p-6">
            <div className="flex items-center justify-between"><span className="text-[13px] font-semibold">How a workflow reads</span><span className="rounded-full bg-sunken px-2.5 py-1 text-[11px] font-semibold text-muted">Example</span></div>
            <ol className="mt-5">
              {STEPS.map(({ Icon, kind, title, note }, i) => (
                <li key={title} className="relative flex gap-4 pb-6 last:pb-0">
                  {i < STEPS.length - 1 && <span className="absolute top-11 bottom-1 left-[19px] w-px bg-fg/15" />}
                  <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken"><Icon size={17} strokeWidth={1.6} /></span>
                  <span className="min-w-0 pt-0.5"><span className="flex items-center gap-2"><span className="font-semibold">{title}</span><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-semibold text-muted">{kind}</span></span><span className="block text-[13px] text-muted">{note}</span></span>
                </li>
              ))}
            </ol>
          </div>
          <ul className="mt-4 grid grid-cols-3 gap-3 text-[13px]">
            {["Every run is logged, step by step", "Nothing is sent before a person approves", "Failed jobs wait in a queue to retry"].map((t) => <li key={t} className="rounded-card bg-surface p-4 leading-snug text-muted">{t}</li>)}
          </ul>
        </div>
      </div>
      <p className="mt-8 text-center text-[11px] text-muted lg:absolute lg:bottom-5 lg:left-10 lg:mt-0 lg:text-left">© 2027 Exora · Final year project demo</p>
    </main>
  );
}
