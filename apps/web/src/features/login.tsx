"use client";

import { SignIn } from "@clerk/nextjs";
import { Loader2, ShieldCheck, Truck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

const BARS = [28, 36, 31, 44, 40, 52, 47, 60, 55, 68, 100];

/**
 * Sign-in screen. Clerk signs people in (email, password, social providers and codes are set up in the Clerk dashboard); the API
 * then trusts Clerk's session token. The workspace screens still run on sample data, so "Open demo workspace" skips sign-in.
 */
export function Login() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const dest = () => { const n = new URLSearchParams(window.location.search).get("next"); return n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/dashboard"; };
  const demo = async () => { setBusy(true); await fetch("/api/auth/demo", { method: "POST" }).catch(() => undefined); router.push(dest()); };
  return (
    <main className="relative min-h-dvh overflow-hidden px-5 py-8 sm:px-10">
      <p className="flex items-center gap-2.5 text-[14px] font-semibold"><span className="relative grid h-9 w-9 place-items-center rounded-[12px] bg-primary text-[16px] font-extrabold text-on-primary shadow-float">E<span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent" /></span>Exora</p>
      <div className="mx-auto mt-6 grid max-w-[1040px] items-center gap-10 lg:mt-[7dvh] lg:grid-cols-[420px_minmax(0,1fr)] lg:gap-14">
        <div className="w-full max-w-[420px] space-y-4 max-lg:mx-auto" aria-busy={busy}>
          <SignIn routing="hash" signUpUrl="/sign-up" fallbackRedirectUrl="/dashboard" appearance={{ elements: { rootBox: "w-full", cardBox: "w-full shadow-none", card: "glass-strong rounded-card w-full shadow-none" } }} />
          <div className="glass-strong rounded-card space-y-3 p-5">
            <button type="button" disabled={busy} onClick={() => void demo()} className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full border border-white/70 bg-white/60 text-[14px] font-semibold transition-colors enabled:hover:bg-white/90 disabled:opacity-80 dark:border-line dark:bg-white/6">{busy ? <><Loader2 size={16} className="animate-spin" aria-hidden />Opening</> : <><ShieldCheck size={16} aria-hidden />Open demo workspace</>}</button>
            <p className="rounded-[14px] bg-sunken px-3 py-2.5 text-[12px] text-muted">The workspace still shows sample data: it is not connected to your account yet.</p>
          </div>
        </div>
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
