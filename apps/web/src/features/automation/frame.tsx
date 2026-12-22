"use client";

import { Bot, FilePlus2, LayoutTemplate, Menu, Plus, Search, ServerOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { btn, Button, TitleSlot } from "@/components/ui";
import { SkeletonRows } from "@/components/automation/kit";
import { AutomationRail } from "@/components/automation/rail";
import { usePopover } from "@/components/use-popover";
import { SessionProvider, useSession } from "@/lib/automation/session";
import { ToastProvider } from "@/lib/automation/toast";
import { AccountMenu } from "./account-menu";
import { Blocked } from "./blocked";
import { AutomationPalette } from "./palette";
import { AutomationSignIn } from "./sign-in";

/**
 * The console's outer frame, at /automation. It is its own app: its own sign-in screen (Clerk, no sign-up), its own top bar and the sidebar.
 * Everything below `Console` can assume a signed-in company. Only the administrator gets past the sign-in; anyone else is told so.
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
  if (s.state.phase === "blocked") return <Centered><Blocked reason={s.state.reason} me={s.state.reason !== "unverified" ? s.state.me : undefined} /></Centered>;
  return <Console>{children}</Console>;
}

/**
 * The signed-in console, laid out like the Exora app: the floating icon rail on the left, and beside it a top bar (the page's title docks into it,
 * then search, the account menu and Create) over the page. On a phone the rail is a drawer behind the menu button.
 */
function Console({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false), [palette, setPalette] = useState(false);
  const close = () => setOpen(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return (
    <div className="mx-auto min-h-dvh max-w-[1800px] lg:grid lg:grid-cols-[92px_minmax(0,1fr)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-full focus:bg-solid focus:px-4 focus:py-2">Skip to content</a>
      {open && <div className="fixed inset-0 z-30 bg-black/35 backdrop-blur-sm lg:hidden" onClick={close} />}
      <aside id="automation-nav" onKeyDown={(e) => e.key === "Escape" && close()} className={`no-print fixed inset-y-0 left-0 z-40 w-[300px] transition-[translate,visibility] duration-200 max-lg:glass-strong max-lg:rounded-r-[28px] lg:visible lg:sticky lg:top-0 lg:h-dvh lg:w-auto lg:translate-x-0 ${open ? "visible translate-x-0" : "invisible -translate-x-full"}`}>
        <AutomationRail onGo={close} />
      </aside>
      <TitleSlot value={slot}>
        <div className="min-w-0 px-4 pb-10 sm:px-6 lg:pr-8 lg:pl-3 print:p-0">
          <TopBar onMenu={() => setOpen(true)} menuOpen={open} onSearch={() => setPalette(true)} setSlot={setSlot} />
          <main id="main">{children}</main>
        </div>
      </TitleSlot>
      {palette && <AutomationPalette onClose={() => setPalette(false)} />}
    </div>
  );
}

function TopBar({ onMenu, menuOpen, onSearch, setSlot }: { onMenu: () => void; menuOpen: boolean; onSearch: () => void; setSlot: (el: HTMLElement | null) => void }) {
  const { can } = useSession();
  return (
    <div className="no-print sticky top-0 z-20 -mx-4 mb-1 flex items-center gap-2.5 px-4 py-4 sm:-mx-6 sm:px-6 lg:-mx-3 lg:px-3">
      {/* The blur and the fade live on their own layer: a mask on the bar itself would also hide the menus that open below it. */}
      <span aria-hidden className="pointer-events-none absolute inset-0 -z-10 backdrop-blur-xl [mask-image:linear-gradient(to_bottom,#000_82%,transparent)]" />
      <button type="button" aria-label="Open menu" aria-expanded={menuOpen} aria-controls="automation-nav" onClick={onMenu} className="glass grid h-11 w-11 shrink-0 place-items-center rounded-full lg:hidden"><Menu size={19} /></button>
      <div ref={setSlot} className="min-w-0 flex-1" />
      <button type="button" onClick={onSearch} aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K" aria-label="Jump to a page or find a workflow" className="glass flex h-11 shrink-0 items-center gap-2.5 rounded-full px-3.5 text-[13px] text-muted transition-shadow hover:shadow-float md:w-[240px] max-md:w-11 max-md:justify-center max-md:px-0">
        <Search size={17} aria-hidden /><span className="truncate max-md:hidden">Jump to a page or workflow…</span>
        <kbd aria-hidden className="ml-auto rounded-md bg-sunken px-1.5 py-0.5 font-sans text-[11px] font-semibold max-md:hidden">⌘K</kbd>
      </button>
      <AccountMenu />
      {can("workflows.write") && <CreateMenu />}
    </div>
  );
}

/** What people start from the top bar, like Create in the Exora app. */
function CreateMenu() {
  const { can } = useSession();
  const { open, setOpen, box } = usePopover();
  const items: [href: string, label: string, note: string, Icon: typeof Plus][] = [
    ["/automation/workflows?new=1", "New workflow", "Blank, or copy a ready-made one", FilePlus2],
    ["/automation/templates", "From a template", "Browse the ready-made workflows", LayoutTemplate],
    ...(can("agents.read") ? [["/automation/agents", "Try an AI agent", "Ask an agent about an order", Bot] as [string, string, string, typeof Plus]] : []),
  ];
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className={`${btn("primary")} h-11 px-5! shadow-[0_8px_20px_-8px_rgb(14_16_22/0.6)] max-sm:w-11 max-sm:px-0!`}><Plus size={17} aria-hidden /><span className="max-sm:sr-only">Create</span></button>
      {open && (
        <ul className="glass-strong absolute top-full right-0 z-30 mt-2 w-72 rounded-[22px] p-2">{items.map(([href, label, note, Icon]) => (
          <li key={href}><Link href={href} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-[16px] p-2 hover:bg-sunken"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken"><Icon size={17} aria-hidden /></span><span><span className="block font-semibold">{label}</span><span className="block text-[12px] text-muted">{note}</span></span></Link></li>
        ))}</ul>
      )}
    </div>
  );
}
