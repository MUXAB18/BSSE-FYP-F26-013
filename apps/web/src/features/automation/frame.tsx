"use client";

import { ChevronDown, ServerOff } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button, TitleSlot } from "@/components/ui";
import { SkeletonRows } from "@/components/automation/kit";
import { SessionProvider, useSession } from "@/lib/automation/session";
import { ToastProvider } from "@/lib/automation/toast";
import { AccountMenu } from "./account-menu";
import { AUTOMATION_NAV, isActive } from "./nav";
import { Blocked } from "./blocked";
import { AutomationSignIn } from "./sign-in";

/**
 * The console's outer frame, at /automation. It is its own app: its own sign-in screen (Clerk, no sign-up), its own top bar and the sidebar.
 * Everything below `Console` can assume a signed-in company. Only an administrator can change anything; others see the same screens read-only.
 */
export function AutomationFrame({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ToastProvider>
        <Gate>{children}</Gate>
      </ToastProvider>
    </SessionProvider>
  );
}

/** The mark and name. In the top bar `compact` drops the name on a phone, so the page title keeps its room. */
function Brand({ compact }: { compact?: boolean }) {
  return <><span className="relative grid h-8 w-8 shrink-0 place-items-center rounded-[11px] bg-primary text-[15px] font-extrabold text-on-primary shadow-float">E<span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent" /></span><span className={`text-[14px] font-semibold ${compact ? "max-sm:sr-only" : ""}`}>Exora <span className="font-medium text-muted">Automation</span></span></>;
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-[520px] content-center gap-6 px-5 py-10">
      <p className="flex items-center justify-center gap-2.5"><Brand /></p>
      {children}
    </main>
  );
}

function Gate({ children }: { children: ReactNode }) {
  const s = useSession();
  if (s.state.phase === "loading") return <Centered><div role="status" aria-label="Loading" className="rounded-card bg-surface"><SkeletonRows rows={4} /></div></Centered>;
  if (s.state.phase === "unreachable") {
    return (
      <Centered>
        <div role="alert" className="rounded-card bg-surface p-8 text-center">
          <ServerOff size={26} aria-hidden className="mx-auto text-muted" />
          <h2 className="mt-3 text-lg font-semibold">The Exora server is not answering</h2>
          <p className="mt-1 text-[14px] text-muted">{s.state.message.replace(/[.!?]*$/, ".")} The automation console shows live data, so it needs the API to be running.</p>
          <Button variant="primary" className="mt-5" onClick={s.retry}>Try again</Button>
        </div>
      </Centered>
    );
  }
  if (s.state.phase === "signed-out") return <AutomationSignIn />;
  if (s.state.phase === "blocked") return <Centered><Blocked reason={s.state.reason} me={s.state.reason === "no-company" ? s.state.me : undefined} /></Centered>;
  return <Console>{children}</Console>;
}

/** The signed-in console: a top bar (page titles dock into it, as in the Exora app) over the sidebar and the page. */
function Console({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <TitleSlot value={slot}>
      <div className="mx-auto min-h-dvh max-w-[1800px] px-4 pb-10 sm:px-6 lg:px-8">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-full focus:bg-solid focus:px-4 focus:py-2">Skip to content</a>
        <div className="no-print sticky top-0 z-20 -mx-4 mb-1 flex items-center gap-3 px-4 py-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          {/* The blur and fade sit on their own layer: a mask on the bar itself would also hide the menu that opens below it. */}
          <span aria-hidden className="pointer-events-none absolute inset-0 -z-10 backdrop-blur-xl [mask-image:linear-gradient(to_bottom,#000_82%,transparent)]" />
          <Link href="/automation" aria-label="Automation overview" className="glass flex h-11 shrink-0 items-center gap-2.5 rounded-full py-1 pr-4 pl-1.5 transition-shadow hover:shadow-float max-sm:pr-1.5"><Brand compact /></Link>
          <div ref={setSlot} className="min-w-0 flex-1 pl-2" />
          <AccountMenu />
        </div>
        <main id="main"><Layout>{children}</Layout></main>
      </div>
    </TitleSlot>
  );
}

function Layout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const { can, state, role, orgName, canEdit, switchCompany } = useSession();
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
          <p className={`mt-2 inline-block rounded-full px-2.5 py-1 text-[11px] font-semibold ${canEdit ? "bg-ok-soft text-ok-ink" : "bg-sunken text-muted"}`}>{canEdit ? "Administrator" : "View only"}</p>
          {!canEdit && <p className="mt-1.5 text-[12px] leading-snug text-muted">Only an administrator can create or change automations.</p>}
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
