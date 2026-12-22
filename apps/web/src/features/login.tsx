"use client";

import { ArrowRight, Eye, EyeOff, Factory, ShieldCheck, Truck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/ui";

/**
 * Sign-in screen. The web demo runs on sample data and has no account system yet
 * (the API's /auth/login exists but the web app does not use it), so this checks the
 * form and opens the demo workspace. Nothing is sent anywhere.
 */
export function Login() {
  const router = useRouter();
  const [f, setF] = useState({ email: "", password: "" });
  const [er, setEr] = useState<{ email?: string; password?: string }>({});
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const x = { email: /^\S+@\S+\.\S+$/.test(f.email.trim()) ? undefined : "Enter your work email.", password: f.password.length >= 8 ? undefined : "Use at least 8 characters." };
    setEr(x);
    if (x.email || x.password) return;
    setBusy(true);
    router.push("/dashboard");
  };
  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden px-5 py-10">
      <div aria-hidden className="pointer-events-none absolute inset-0 hidden min-[1360px]:block">
        <div className="absolute top-[18%] left-[4%] w-60 -rotate-3 rounded-card bg-surface p-4"><span className="flex items-center gap-2 text-[12px] text-muted"><Factory size={14} />On the floor today</span><p className="figure mt-2 text-[30px] font-semibold tabular-nums">12,480</p><p className="text-[12px] text-muted">pieces finished</p><span className="mt-3 flex h-8 items-end gap-[3px]">{[30, 45, 38, 60, 52, 70, 64, 85, 100].map((h, i) => <span key={i} className="w-[5px] rounded-full bg-fg" style={{ height: `${h}%`, opacity: i === 8 ? 1 : 0.25 }} />)}</span></div>
        <div className="absolute right-[4%] bottom-[16%] w-64 rotate-2 rounded-card bg-surface p-4"><span className="flex items-center gap-2 text-[12px] text-muted"><Truck size={14} />Next shipment</span><p className="mt-2 text-[16px] font-semibold">On track for Friday</p><span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-fg/10"><span className="block h-full w-[78%] rounded-full bg-fg" /></span><p className="mt-1.5 text-[12px] text-muted">78% produced</p></div>
      </div>
      <div className="relative w-full max-w-[400px]">
        <div className="mb-7 text-center"><span className="mx-auto grid h-14 w-14 place-items-center rounded-[18px] bg-primary text-[26px] font-extrabold text-on-primary shadow-float">E<span className="absolute ml-9 -mt-8 h-2.5 w-2.5 rounded-full bg-accent" /></span>
          <h1 className="mt-5 text-[28px] font-semibold tracking-tight">Welcome back</h1><p className="mt-1 text-[14px] text-muted">Sign in to see where every order stands.</p></div>
        <form noValidate onSubmit={submit} className="glass-strong rounded-card space-y-4 p-6">
          <Field label="Work email" error={er.email}>{(p) => <input {...p} type="email" autoComplete="email" autoFocus placeholder="you@company.com" value={f.email} onChange={(e) => { setF({ ...f, email: e.target.value }); setEr({ ...er, email: undefined }); }} />}</Field>
          <Field label="Password" error={er.password}>{(p) => (
            <div className="relative"><input {...p} type={show ? "text" : "password"} autoComplete="current-password" placeholder="At least 8 characters" className={`${p.className} pr-12`} value={f.password} onChange={(e) => { setF({ ...f, password: e.target.value }); setEr({ ...er, password: undefined }); }} />
              <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"} className="absolute top-1/2 right-2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-muted hover:bg-sunken">{show ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>)}</Field>
          <button type="submit" disabled={busy} className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-primary text-[15px] font-semibold text-on-primary shadow-float transition-transform hover:-translate-y-px disabled:opacity-60">{busy ? "Opening…" : <>Sign in<ArrowRight size={16} aria-hidden /></>}</button>
          <p className="flex items-start gap-2 rounded-[14px] bg-sunken px-3 py-2.5 text-[12px] text-muted"><ShieldCheck size={14} className="mt-0.5 shrink-0" aria-hidden />This is a demo workspace with sample data. Any email and a password of 8 or more characters opens it, and nothing is sent.</p>
        </form>
      </div>
    </main>
  );
}
