"use client";

import { Eye, EyeOff, Lock, Loader2, Mail, ShieldCheck, Truck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

const BARS = [28, 36, 31, 44, 40, 52, 47, 60, 55, 68, 100];

/**
 * Sign-in screen, laid out like the reference: form card on the left, a few sample cards on the right.
 * The web demo runs on sample data and has no account system yet (the API's /auth/login exists but the
 * web app does not use it), so this checks the form and opens the demo workspace. Nothing is sent anywhere.
 */
export function Login() {
  const router = useRouter();
  const [f, setF] = useState({ email: "", password: "" });
  const [er, setEr] = useState<{ email?: string; password?: string }>({});
  const [show, setShow] = useState(false);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState<"in" | "sso" | null>(null);
  const go = (how: "in" | "sso") => { setBusy(how); window.setTimeout(() => router.push("/dashboard"), 900); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const x = { email: /^\S+@\S+\.\S+$/.test(f.email.trim()) ? undefined : "Enter your work email.", password: f.password.length >= 8 ? undefined : "Use at least 8 characters." };
    setEr(x);
    if (!x.email && !x.password) go("in");
  };
  const input = "w-full min-h-[46px] rounded-full border border-white/70 bg-white/70 py-2 pr-4 pl-11 text-[14px] outline-none placeholder:text-muted/70 focus:border-fg/40 dark:border-line dark:bg-white/6";
  return (
    <main className="relative min-h-dvh overflow-hidden px-5 py-8 sm:px-10">
      <p className="flex items-center gap-2.5 text-[14px] font-semibold"><span className="relative grid h-9 w-9 place-items-center rounded-[12px] bg-primary text-[16px] font-extrabold text-on-primary shadow-float">E<span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent" /></span>Exora</p>
      <div className="mx-auto mt-6 grid max-w-[1040px] items-center gap-10 lg:mt-[7dvh] lg:grid-cols-[400px_minmax(0,1fr)] lg:gap-14">
        <form noValidate onSubmit={submit} aria-busy={busy !== null} className="glass-strong rounded-card w-full max-w-[420px] space-y-4 p-7 max-lg:mx-auto">
          <div><h1 className="text-[28px] font-semibold tracking-tight">Welcome back</h1><p className="mt-1 text-[14px] text-muted">Sign in to see where every order stands.</p></div>
          <div><label htmlFor="em" className="mb-1.5 block text-[12px] text-muted">Work email</label>
            <div className="relative"><Mail size={16} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" aria-hidden /><input id="em" type="email" autoComplete="email" autoFocus aria-invalid={!!er.email} aria-describedby={er.email ? "em-e" : undefined} placeholder="you@company.com" className={input} value={f.email} onChange={(e) => { setF({ ...f, email: e.target.value }); setEr({ ...er, email: undefined }); }} /></div>
            {er.email && <p id="em-e" className="mt-1.5 px-3 text-[12px] text-danger-ink">{er.email}</p>}</div>
          <div><label htmlFor="pw" className="mb-1.5 block text-[12px] text-muted">Password</label>
            <div className="relative"><Lock size={16} className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" aria-hidden /><input id="pw" type={show ? "text" : "password"} autoComplete="current-password" aria-invalid={!!er.password} aria-describedby={er.password ? "pw-e" : undefined} placeholder="At least 8 characters" className={`${input} pr-16`} value={f.password} onChange={(e) => { setF({ ...f, password: e.target.value }); setEr({ ...er, password: undefined }); }} />
              <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"} className="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-1 rounded-full px-2 py-1 text-[12px] text-muted hover:text-fg">{show ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}{show ? "Hide" : "Show"}</button></div>
            {er.password && <p id="pw-e" className="mt-1.5 px-3 text-[12px] text-danger-ink">{er.password}</p>}</div>
          <div className="flex items-center justify-between text-[13px]">
            <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="peer sr-only" /><span aria-hidden className="grid h-[18px] w-[18px] place-items-center rounded-[6px] border border-fg/30 bg-white/70 text-transparent peer-checked:border-primary peer-checked:bg-primary peer-checked:text-on-primary peer-focus-visible:ring-2 peer-focus-visible:ring-fg/40"><svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m2.5 6.2 2.3 2.3 4.7-5" /></svg></span>Keep me signed in</label>
            <button type="button" onClick={() => setEr({ ...er, email: "Password reset is not set up in this demo." })} className="font-medium hover:underline">Forgot password?</button></div>
          <button type="submit" disabled={busy !== null} className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-primary text-[15px] font-semibold text-on-primary shadow-float transition-transform enabled:hover:-translate-y-px disabled:opacity-80">{busy === "in" ? <><Loader2 size={16} className="animate-spin" aria-hidden />Signing in</> : "Sign in"}</button>
          <p className="text-center text-[12px] text-muted" aria-hidden>or</p>
          <button type="button" disabled={busy !== null} onClick={() => go("sso")} className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full border border-white/70 bg-white/60 text-[14px] font-semibold transition-colors enabled:hover:bg-white/90 disabled:opacity-80 dark:border-line dark:bg-white/6">{busy === "sso" ? <><Loader2 size={16} className="animate-spin" aria-hidden />Opening</> : <><ShieldCheck size={16} aria-hidden />Continue with SSO</>}</button>
          <p className="text-center text-[12px] text-muted">New to Exora? Ask your team owner for an invite.</p>
          <p className="rounded-[14px] bg-sunken px-3 py-2.5 text-[12px] text-muted">Demo workspace with sample data. Any email and a password of 8 or more characters opens it. Nothing is sent.</p>
        </form>
        <div aria-hidden className="relative hidden max-w-[560px] space-y-4 lg:block">
          <div className="rounded-card bg-surface p-5"><div className="flex items-center justify-between"><span className="text-[13px] font-semibold">This week</span><span className="rounded-full bg-ok-soft px-2 py-1 text-[11px] font-bold text-ok-ink">+14.2%</span></div>
            <p className="figure mt-3 flex items-baseline gap-2"><span className="text-[44px] font-semibold tabular-nums">12,480</span><span className="text-[13px] text-muted">pieces finished of 15,000</span></p>
            <span className="mt-5 flex h-24 items-end gap-2">{BARS.map((h, i) => <span key={i} className={`flex-1 rounded-t-[8px] ${i === BARS.length - 1 ? "bg-fg" : "bg-fg/15"}`} style={{ height: `${h}%` }} />)}</span></div>
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-card bg-surface p-4"><span className="flex items-center gap-2 text-[12px] text-muted"><Truck size={14} />Next shipment</span><p className="mt-2 text-[16px] font-semibold">On track for Friday</p><span className="mt-2 inline-block rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-bold text-warn-ink">Final checks</span><span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className="block h-full w-[78%] rounded-full bg-fg" /></span></div>
            <div className="rounded-card bg-surface p-4"><p className="text-[13px] leading-snug">“We always know where every lot is, without a single phone call.”</p><p className="mt-3 text-[12px] font-semibold">Buyer, sample feedback</p><p className="text-[11px] text-muted">Sample quote for this demo</p></div></div>
        </div>
      </div>
      <p className="absolute bottom-5 left-5 text-[11px] text-muted sm:left-10">© 2027 Exora · Final year project demo</p>
    </main>
  );
}
