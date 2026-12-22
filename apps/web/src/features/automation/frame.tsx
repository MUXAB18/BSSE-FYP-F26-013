"use client";

import { ChevronDown, LogIn, ServerOff } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { btn, Button, PageHeader } from "@/components/ui";
import { SkeletonRows } from "@/components/automation/kit";
import { SessionProvider, useSession } from "@/lib/automation/session";
import { ToastProvider } from "@/lib/automation/toast";
import { AUTOMATION_NAV, isActive } from "./nav";

/** The module's outer frame: the session, toasts, the sidebar and the sign-in screen. Every page below it can assume a signed-in company. */
export function AutomationFrame({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ToastProvider>
        <Gate>{children}</Gate>
      </ToastProvider>
    </SessionProvider>
  );
}

function Gate({ children }: { children: ReactNode }) {
  const s = useSession();
  if (s.state.phase === "loading") return <div className="py-6"><PageHeader title="Automation engine" /><div className="rounded-card bg-surface"><SkeletonRows rows={5} /></div></div>;
  if (s.state.phase === "unreachable") {
    return (
      <div className="py-6"><PageHeader title="Automation engine" />
        <div role="alert" className="mx-auto max-w-md rounded-card bg-surface p-8 text-center">
          <ServerOff size={26} aria-hidden className="mx-auto text-muted" />
          <h2 className="mt-3 text-lg font-semibold">The Exora server is not answering</h2>
          <p className="mt-1 text-[14px] text-muted">{s.state.message} The automation engine shows live data, so it needs the API to be running.</p>
          <Button variant="primary" className="mt-5" onClick={s.retry}>Try again</Button>
        </div>
      </div>
    );
  }
  if (s.state.phase === "signed-out") return <SignedOut />;
  return <Layout>{children}</Layout>;
}

function SignedOut() {
  return (
    <div className="py-6"><PageHeader title="Automation engine" sub="Sign in to see live data" />
      <div className="mx-auto max-w-md rounded-card bg-surface p-8 text-center">
        <LogIn size={26} aria-hidden className="mx-auto text-muted" />
        <h2 className="mt-3 text-lg font-semibold">Sign in with a server account</h2>
        <p className="mt-1 text-[14px] text-muted">The automation engine shows your company&apos;s real workflows, runs and queue. The demo workspace has no server account behind it, so there is nothing to show there.</p>
        <Link href="/login?next=/automationengine" className={`${btn("primary")} mt-5`}>Go to sign in</Link>
      </div>
    </div>
  );
}

function Layout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { can, state, role, orgName, switchCompany } = useSession();
  const [open, setOpen] = useState(false);
  const groups = AUTOMATION_NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.needs || can(i.needs)) })).filter((g) => g.items.length);
  const current = groups.flatMap((g) => g.items).find((i) => isActive(path, i.href));
  const companies = state.phase === "ready" ? state.me.memberships : [];
  const nav = (
    <nav aria-label="Automation" className="space-y-4">
      {groups.map((g) => (
        <div key={g.title}>
          <h2 className="px-3 pb-1 text-[12px] font-semibold tracking-wide text-muted uppercase">{g.title}</h2>
          <ul className="space-y-0.5">
            {g.items.map((i) => {
              const active = isActive(path, i.href), Icon = i.icon;
              return (
                <li key={i.href}>
                  <Link href={i.href} onClick={() => setOpen(false)} aria-current={active ? "page" : undefined}
                    className={`flex min-h-10 items-center gap-2.5 rounded-full px-3 text-[14px] font-medium transition-colors ${active ? "bg-primary text-on-primary" : "text-muted hover:bg-sunken hover:text-fg"}`}>
                    <Icon size={17} aria-hidden strokeWidth={1.6} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{i.label}</span>
                    {i.soon && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${active ? "bg-white/20" : "bg-sunken"}`}>Soon</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
  return (
    <div className="gap-6 py-2 lg:grid lg:grid-cols-[216px_minmax(0,1fr)]">
      <aside className="no-print lg:sticky lg:top-[84px] lg:self-start">
        <div className="mb-3 rounded-[20px] bg-surface p-3">
          <p className="truncate text-[14px] font-semibold">{orgName}</p>
          <p className="text-[12px] text-muted capitalize">{role?.replace(/_/g, " ")}</p>
          {companies.length > 1 && (
            <label className="mt-2 block"><span className="sr-only">Switch company</span>
              <select aria-label="Switch company" value={state.phase === "ready" ? state.orgId : ""} onChange={(e) => switchCompany(e.target.value)} className="field field-soft min-h-9! text-[13px]">
                {companies.map((c) => <option key={c.orgId} value={c.orgId}>{c.orgName}</option>)}
              </select>
            </label>
          )}
        </div>
        <button type="button" aria-expanded={open} aria-controls="automation-menu" onClick={() => setOpen(!open)} className="glass mb-3 flex min-h-11 w-full items-center justify-between rounded-full px-4 text-[14px] font-semibold lg:hidden">
          <span>{current?.label ?? "Automation menu"}</span><ChevronDown size={16} aria-hidden className={open ? "rotate-180" : ""} />
        </button>
        <div id="automation-menu" className={`${open ? "block" : "hidden"} mb-4 max-lg:rounded-[20px] max-lg:bg-surface max-lg:p-2 lg:mb-0 lg:block`}>{nav}</div>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
