"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { CompanySetup } from "@/components/company-setup";
import { useEmailSession } from "@/lib/email/session";

/** An account meant for the automation console only never sees the Exora app: it is sent to /automation. What it may do is still decided by the API. */
export function AutomationOnlyGate({ children }: { children: ReactNode }) {
  const { state, retry } = useEmailSession();
  const router = useRouter();
  const away = (state.phase === "ready" || state.phase === "no-company") && !!state.me.automationOnly;
  useEffect(() => { if (away) router.replace("/automation"); }, [away, router]);
  if (away) return <p className="p-6 text-muted">Opening automation…</p>;
  if (state.phase === "no-company") return (
    <main className="mx-auto w-full max-w-[520px] px-5 py-10">
      <div className="glass-strong rounded-card p-7">
        <h1 className="text-[22px] font-bold tracking-tight">Set up your company</h1>
        <p className="mt-1 text-[13px] text-muted">A few questions, so your account fits the way you work.</p>
        <CompanySetup onDone={retry} />
      </div>
    </main>
  );
  return <>{children}</>;
}
