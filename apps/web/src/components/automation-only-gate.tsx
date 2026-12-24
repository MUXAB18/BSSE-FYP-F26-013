"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useEmailSession } from "@/lib/email/session";

/** An account meant for the automation console only never sees the Exora app: it is sent to /automation. What it may do is still decided by the API. */
export function AutomationOnlyGate({ children }: { children: ReactNode }) {
  const { state } = useEmailSession();
  const router = useRouter();
  const away = (state.phase === "ready" || state.phase === "no-company") && !!state.me.automationOnly;
  useEffect(() => { if (away) router.replace("/automation"); }, [away, router]);
  return away ? <p className="p-6 text-muted">Opening automation…</p> : <>{children}</>;
}
