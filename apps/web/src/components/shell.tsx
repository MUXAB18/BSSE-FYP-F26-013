"use client";

import {
  Bell, LogOut, Users, Building2, Calculator, Calendar, ChartNoAxesColumn, ChartPie, ChevronDown, CirclePlus, ClipboardList, ClipboardPaste, CornerDownLeft, Factory, House, Inbox, Link2, type LucideIcon, Megaphone, MessagesSquare, Menu, Moon, Zap, Pause, Play, Plus, Search, Settings, Sparkles, Sun, Target, Ticket, TrendingUp, TriangleAlert, UsersRound, Wallet, Workflow, X,
} from "lucide-react";
import { useClerk, useUser } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TODAY, org } from "@/lib/demo/catalog";
import { suggestions } from "@/lib/domain/crm-ai";
import { isOpen, nextTask } from "@/lib/domain/leads";
import { isActive } from "@/lib/domain/orders";
import { milestoneStatus } from "@/lib/domain/payments";
import { fmtDateTime, money } from "@/lib/format";
import { usePref } from "@/lib/prefs";
import { useApp } from "@/lib/store";
import { Avatar, btn, TitleSlot } from "./ui";


/** The rounded checklist square from the reference rail; lucide has no exact match. */
const OrdersIcon = (({ size = 24, strokeWidth = 1.5, className }: { size?: number | string; strokeWidth?: number | string; className?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={className}><rect x="3.5" y="3.5" width="17" height="17" rx="5" /><path d="m8 9.6 1.3 1.3L11.8 8.4" /><path d="M14 10h2.5" /><path d="M8 15h8" /></svg>
)) as unknown as LucideIcon;

type Item = [href: string, label: string, icon: LucideIcon];
const NAV: { title?: string; items: Item[] }[] = [
  { items: [["/dashboard", "Home", House], ["/calendar", "Calendar", Calendar]] },
  { title: "Sales", items: [["/crm", "CRM assistant", Megaphone], ["/leads", "Leads", Ticket], ["/inbox", "Inbox", MessagesSquare], ["/buyers", "Customers", UsersRound], ["/planner", "Order planner", Calculator]] },
  { title: "Work", items: [["/orders", "Orders", OrdersIcon], ["/production", "Production", Factory], ["/vendors", "Vendors", Building2], ["/issues", "Issues", TriangleAlert]] },
  { title: "Follow-up", items: [["/reports", "Reports", ChartPie], ["/delivery", "Delivery", Inbox], ["/automations", "Automations", Workflow], ["/automationengine", "Automation engine", Zap], ["/connections", "Connections", Link2], ["/payments", "Payments", Wallet], ["/insights", "Insights", ChartNoAxesColumn], ["/forecast", "Forecast", TrendingUp]] },
];

/** Open state for a small menu that closes on Escape or a click elsewhere. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); box.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return { open, setOpen, box };
}

export function Shell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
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
      <aside id="nav" onKeyDown={(e) => e.key === "Escape" && close()} className={`no-print fixed inset-y-0 left-0 z-40 w-[300px] transition-[translate,visibility] duration-200 max-lg:glass-strong max-lg:rounded-r-[28px] lg:visible lg:sticky lg:top-0 lg:h-dvh lg:w-auto lg:translate-x-0 ${open ? "visible translate-x-0" : "invisible -translate-x-full"}`}>
        <Rail onGo={close} />
      </aside>
      <TitleSlot value={slot}>
        <div className="min-w-0 px-4 pb-10 sm:px-6 lg:pr-8 lg:pl-3 print:p-0">
          <TopBar onMenu={() => setOpen(true)} menuOpen={open} onSearch={() => setPalette(true)} setSlot={setSlot} />
          <main id="main">{children}</main>
          <LiveBar />
        </div>
      </TitleSlot>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </div>
  );
}

/** Labels in the rail are folded away until the pointer or keyboard focus is anywhere in it. */
const LBL = "whitespace-nowrap max-lg:hidden lg:opacity-0 lg:transition-opacity lg:duration-200 lg:group-hover/rail:opacity-100 lg:group-hover/rail:delay-100 lg:group-focus-within/rail:opacity-100";
const GROW = "lg:transition-[width,background-color,box-shadow] lg:group-hover/rail:bg-solid/92 lg:group-hover/rail:shadow-float lg:group-focus-within/rail:bg-solid/92 lg:backdrop-blur-xl lg:overflow-x-hidden lg:duration-300 lg:ease-[cubic-bezier(0.22,1,0.36,1)] lg:delay-150 lg:group-hover/rail:w-[232px] lg:group-hover/rail:delay-0 lg:group-focus-within/rail:w-[232px] lg:group-focus-within/rail:delay-0";

/** The floating icon rail on wide screens, and the labelled drawer on phones. */
function Rail({ onGo }: { onGo: () => void }) {
  const path = usePathname();
  const { reports, leads, buyers, members, promises, orders, issues, crmAuto, delivery, links } = useApp();
  const [tip, setTip] = useState<{ text: string; top: number } | null>(null);
  const me = members[0];
  const badge: Record<string, [n: number, what: string]> = {
    "/issues": [issues.filter((i) => i.status === "open").length, "open"],
    "/reports": [reports.filter((r) => r.status === "pending_approval").length, "waiting for approval"],
    "/delivery": [delivery.items.filter((d) => d.status === "failed").length, "failed"],
    "/automations": [links.runs.filter((r) => r.status === "failed").length, "failed runs"],
    "/connections": [links.accounts.filter((a) => a.status !== "connected").length, "need attention"],
    "/crm": [suggestions({ leads, buyers, orders }, TODAY).filter((x) => !crmAuto.dismissed.includes(x.key)).length, "suggestions"],
    "/leads": [leads.filter((l) => isOpen(l) && (nextTask(l.crm.tasks)?.due ?? "9") <= TODAY).length, "to follow up today"],
    "/orders": [[...promises.values()].filter((p) => p.risk === "late").length, "late"],
    "/payments": [orders.filter((o) => isActive(o) || o.status === "shipped").flatMap((o) => o.milestones).filter((m) => milestoneStatus(m, TODAY) === "overdue").length, "overdue"],
  };
  // Labels are hidden in the rail, so each icon gets a tooltip on hover and on keyboard focus.
  const hint = (text: string) => {
    const show = (e: { currentTarget: HTMLElement }) => { const r = e.currentTarget.getBoundingClientRect(); setTip({ text, top: r.top + r.height / 2 }); };
    return { onMouseEnter: show, onFocus: show, onMouseLeave: () => setTip(null), onBlur: () => setTip(null) };
  };
  const row = (active: boolean) => `relative flex h-11 w-full items-center gap-3 overflow-hidden rounded-full px-2 font-semibold transition-[background-color,box-shadow,color] duration-300 lg:px-0 lg:pl-3 ${active ? "bg-solid text-fg shadow-[0_2px_8px_rgb(40_52_100/0.2)]" : "text-muted hover:bg-sunken hover:text-fg"}`;
  const tool = "flex h-11 items-center gap-3 overflow-hidden rounded-full font-semibold text-muted transition-[background-color,color,box-shadow] duration-300 hover:bg-sunken hover:text-fg max-lg:w-11 max-lg:justify-center lg:w-full lg:pl-3";
  return (
    <div className="group/rail flex h-full flex-col gap-3 p-3 lg:items-start lg:py-4 lg:pr-0 lg:pl-4">
      <div className="flex items-center gap-3 px-1 lg:flex-col lg:px-0">
        <Link href="/dashboard" onClick={onGo} aria-label="Exora home" {...hint("Exora")} className="grid h-12 w-12 shrink-0 place-items-center rounded-[16px] bg-primary text-on-primary lg:ml-1 shadow-[0_6px_16px_-4px_rgb(14_16_22/0.5)]">
          <span className="relative text-[24px] leading-none font-extrabold tracking-tighter">E<span aria-hidden className="absolute -top-0.5 -right-1.5 h-2 w-2 rounded-full bg-accent" /></span>
        </Link>
        <span className="text-lg font-bold tracking-tight lg:hidden">Exora</span>
        <button type="button" aria-label="Close menu" onClick={onGo} className="glass ml-auto grid h-10 w-10 place-items-center rounded-full lg:hidden"><X size={18} /></button>
        <Link href="/orders/new" onClick={onGo} aria-label="New order" {...hint("New order")} className="glass grid h-11 w-11 place-items-center rounded-full transition-shadow hover:shadow-float lg:ml-1.5 max-lg:hidden"><CirclePlus size={22} aria-hidden strokeWidth={1.5} /></Link>
      </div>

      <nav aria-label="Main" className={`glass min-h-0 flex-1 overflow-y-auto rounded-[28px] p-1.5 [scrollbar-width:none] lg:w-14 lg:rounded-[28px] ${GROW}`}>
        {NAV.map((g, i) => (
          <Fragment key={i}>
            {i > 0 && <div aria-hidden className="mx-3 my-1.5 h-px bg-line lg:mx-2.5" />}
            {g.title && <h2 className="px-3 pt-1 pb-1 text-[12px] font-semibold tracking-wide text-muted uppercase lg:hidden">{g.title}</h2>}
            <ul className="space-y-0.5">{g.items.map(([href, label, Icon]) => {
              const active = path.startsWith(href);
              const [n, what] = badge[href] ?? [0, ""];
              return (
                <li key={href}><Link href={href} onClick={onGo} aria-current={active ? "page" : undefined} className={row(active)}>
                  <Icon size={19} aria-hidden strokeWidth={1.5} className="shrink-0" />
                  <span className={`text-[14px] max-lg:inline ${LBL.replace("max-lg:hidden ", "")}`}>{label}</span>
                  {n > 0 && <><span aria-hidden className="absolute top-0.5 left-[27px] grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] leading-none font-bold text-on-accent transition-opacity duration-200 max-lg:hidden lg:group-hover/rail:opacity-0 lg:group-focus-within/rail:opacity-0">{n}</span>
                    <span title={`${n} ${what}`} className="ml-auto grid h-6 min-w-6 place-items-center rounded-full bg-accent px-1.5 text-[13px] leading-none font-bold text-on-accent lg:mr-3 lg:opacity-0 lg:transition-opacity lg:duration-200 lg:group-hover/rail:opacity-100 lg:group-hover/rail:delay-100 lg:group-focus-within/rail:opacity-100">{n}<span className="sr-only"> {what}</span></span></>}
                </Link></li>);
            })}</ul>
          </Fragment>))}
      </nav>

      <div className={`glass flex items-center gap-1 rounded-[28px] p-1.5 lg:w-14 lg:flex-col lg:items-stretch ${GROW}`}>
        <ThemeButton className={tool} />
        <Link href="/settings" onClick={onGo} aria-label="Settings" aria-current={path === "/settings" ? "page" : undefined} className={`${tool} ${path === "/settings" ? "bg-solid text-fg shadow-[0_2px_8px_rgb(40_52_100/0.2)]" : ""}`}><Settings size={19} aria-hidden strokeWidth={1.5} className="shrink-0 max-lg:mx-auto" /><span className={`text-[14px] ${LBL}`}>Settings</span></Link>
        <SignOutButton className={tool} />
        <Link href="/profile" onClick={onGo} aria-label={`${me.name}, my profile`} aria-current={path === "/profile" ? "page" : undefined} className="flex h-11 items-center gap-3 overflow-hidden rounded-full max-lg:w-11 lg:w-full lg:pl-1"><Avatar name={me.name} photo={me.photo} size={36} /><span className={`text-[14px] font-semibold ${LBL}`}>{me.name}</span></Link>
        <span className="ml-1 min-w-0 lg:hidden"><span className="block truncate text-sm leading-tight font-semibold">{me.name}</span><span className="block text-[12px] text-muted">My profile</span></span>
      </div>
      {tip && <span role="presentation" className="pointer-events-none fixed left-[86px] z-50 -translate-y-1/2 rounded-full bg-primary px-3.5 py-2 text-[13px] font-semibold whitespace-nowrap text-on-primary shadow-float max-lg:hidden" style={{ top: tip.top }}>{tip.text}</span>}
    </div>
  );
}

/** Clears the demo workspace, ends the Clerk session, and goes to the sign-in page. */
function useSignOut() {
  const router = useRouter();
  const { signOut } = useClerk();
  const [busy, setBusy] = useState(false);
  const out = async () => { setBusy(true); await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined); await signOut().catch(() => undefined); router.push("/login"); router.refresh(); };
  return { out, busy };
}

function SignOutButton({ className }: { className: string }) {
  const { out, busy } = useSignOut();
  return (
    <button type="button" onClick={() => void out()} disabled={busy} className={className}>
      <LogOut size={19} aria-hidden strokeWidth={1.5} className="shrink-0 max-lg:mx-auto" /><span className={`text-[14px] ${LBL}`}>{busy ? "Signing out" : "Sign out"}</span>
    </button>
  );
}

function ThemeButton({ className }: { className: string }) {
  const [theme, setTheme] = usePref("theme");
  const dark = theme === "dark";
  // Both icons are in the page and CSS picks one from the theme, so it is right on the first paint after a reload.
  return (
    <button type="button" role="switch" aria-checked={dark} aria-label="Dark mode" onClick={() => setTheme(dark ? "" : "dark")} className={className}>
      <Moon size={19} aria-hidden strokeWidth={1.5} className="shrink-0 max-lg:mx-auto dark:hidden" /><Sun size={19} aria-hidden strokeWidth={1.5} className="hidden shrink-0 max-lg:mx-auto dark:block" />
      <span className={`text-[14px] ${LBL}`}>{dark ? "Light mode" : "Dark mode"}</span>
    </button>
  );
}

function TopBar({ onMenu, menuOpen, onSearch, setSlot }: { onMenu: () => void; menuOpen: boolean; onSearch: () => void; setSlot: (el: HTMLElement | null) => void }) {
  return (
    <div className="no-print sticky top-0 z-20 -mx-4 mb-1 flex items-center gap-2.5 px-4 py-4 sm:-mx-6 sm:px-6 lg:-mx-3 lg:px-3">
      {/* The blur and the fade live on their own layer: a mask on the bar itself would also hide the menus that open below it. */}
      <span aria-hidden className="pointer-events-none absolute inset-0 -z-10 backdrop-blur-xl [mask-image:linear-gradient(to_bottom,#000_82%,transparent)]" />
      <button type="button" aria-label="Open menu" aria-expanded={menuOpen} aria-controls="nav" onClick={onMenu} className="glass grid h-11 w-11 shrink-0 place-items-center rounded-full lg:hidden"><Menu size={19} /></button>
      <div ref={setSlot} className="min-w-0 flex-1" />
      <SearchTrigger onClick={onSearch} />
      <LiveSwitch />
      <Notifications />
      <ProfileMenu />
      <CreateMenu />
    </div>
  );
}

const ROLE = { owner: "Owner", manager: "Manager", supervisor: "Supervisor", worker: "Worker" } as const;
const ACCOUNT_LINKS: [href: string, label: string, icon: LucideIcon][] = [["/profile", "My profile", Users], ["/settings", "Organisation", Building2], ["/settings?tab=team", "Team and roles", UsersRound], ["/connections", "Linked accounts", Link2]];

/** The person's menu in the top bar: who is signed in, the account pages, dark mode and sign out. */
function ProfileMenu() {
  const { members } = useApp();
  const me = members[0];
  const { open, setOpen, box } = usePopover();
  const [theme, setTheme] = usePref("theme");
  const { user } = useUser();
  const { out, busy } = useSignOut();
  const dark = theme === "dark";
  const email = user?.primaryEmailAddress?.emailAddress;
  const row = "flex min-h-11 w-full items-center gap-3 rounded-[14px] px-3 text-left text-[14px] font-semibold transition-colors hover:bg-sunken";
  return (
    <div ref={box} className="relative hidden shrink-0 md:block">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={`${me.name}, account menu`} onClick={() => setOpen(!open)} className="glass flex h-11 items-center gap-2 rounded-full py-1 pr-3 pl-1 text-sm font-semibold transition-shadow hover:shadow-float">
        <Avatar name={me.name} photo={me.photo} size={32} />{me.name.split(" ")[0]}<ChevronDown size={14} aria-hidden className={`text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="glass-strong absolute top-full right-0 z-30 mt-2 w-[300px] rounded-[24px] p-2">
          <div className="flex items-center gap-3 rounded-[18px] bg-sunken p-3">
            <Avatar name={me.name} photo={me.photo} size={48} />
            <div className="min-w-0"><p className="truncate font-semibold">{me.name}</p><p className="truncate text-[13px] text-muted">{ROLE[me.role]} · {org.name}</p><p className="truncate text-[12px] text-muted">{email ?? "Demo workspace, sample data"}</p></div>
          </div>
          <ul className="mt-2">
            {ACCOUNT_LINKS.map(([href, label, Icon]) => <li key={href}><Link href={href} onClick={() => setOpen(false)} className={row}><Icon size={17} aria-hidden strokeWidth={1.6} className="shrink-0 text-muted" />{label}</Link></li>)}
            <li><button type="button" role="switch" aria-checked={dark} onClick={() => setTheme(dark ? "" : "dark")} className={row}>
              <Moon size={17} aria-hidden strokeWidth={1.6} className="shrink-0 text-muted dark:hidden" /><Sun size={17} aria-hidden strokeWidth={1.6} className="hidden shrink-0 text-muted dark:block" />Dark mode
              <span aria-hidden className={`ml-auto h-6 w-10 rounded-full p-0.5 transition-colors ${dark ? "bg-primary" : "bg-fg/15"}`}><span className={`block h-5 w-5 rounded-full bg-solid shadow transition-transform ${dark ? "translate-x-4" : ""}`} /></span></button></li>
          </ul>
          <div className="mt-1 border-t border-line pt-1"><button type="button" onClick={() => void out()} disabled={busy} className={`${row} disabled:opacity-60`}><LogOut size={17} aria-hidden strokeWidth={1.6} className="shrink-0 text-muted" />{busy ? "Signing out" : "Sign out"}</button></div>
        </div>
      )}
    </div>
  );
}

function SearchTrigger({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K" aria-label="Search or jump to a page" className="glass flex h-11 shrink-0 items-center gap-2.5 rounded-full px-3.5 text-[13px] text-muted transition-shadow hover:shadow-float max-md:w-11 max-md:justify-center max-md:px-0 md:w-[260px] xl:w-[300px]">
      <Search size={17} aria-hidden /><span className="truncate max-md:hidden">Search orders, customers…</span>
      <kbd aria-hidden className="ml-auto rounded-md bg-sunken px-1.5 py-0.5 font-sans text-[11px] font-semibold max-md:hidden">⌘K</kbd>
    </button>
  );
}

const CREATE: [href: string, label: string, note: string, icon: LucideIcon][] = [
  ["/orders/new", "New order", "From a PO or by hand", ClipboardList], ["/orders/new?paste=1", "Paste a message", "Read an order from WhatsApp or email", ClipboardPaste], ["/leads?new=1", "Add lead", "Someone who may buy", Target], ["/buyers?new=1", "Add customer", "Someone you already sell to", Users], ["/issues?new=1", "Report issue", "Something is holding up work", TriangleAlert],
];
function CreateMenu() {
  const { open, setOpen, box } = usePopover();
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${btn("primary")} h-11 px-5! shadow-[0_8px_20px_-8px_rgb(14_16_22/0.6)] max-sm:w-11 max-sm:px-0!`}><Plus size={17} aria-hidden /><span className="max-sm:sr-only">Create</span></button>
      {open && <ul className="glass-strong absolute top-full right-0 mt-2 w-72 rounded-[22px] p-2">{CREATE.map(([href, label, note, Icon]) => (
        <li key={href}><Link href={href} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-[16px] p-2 hover:bg-sunken"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken"><Icon size={17} aria-hidden /></span><span><span className="block font-semibold">{label}</span><span className="block text-[13px] text-muted">{note}</span></span></Link></li>))}</ul>}
    </div>
  );
}

/** Demo only: plays a working factory so the dates, charts and reports move on their own. */
function LiveSwitch() {
  const { live, setLive } = useApp();
  return (
    <button type="button" aria-pressed={live} title="Plays simulated factory updates on the demo data" onClick={() => setLive(!live)} className={`flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors max-2xl:w-11 max-2xl:justify-center max-2xl:px-0 ${live ? "bg-lime text-on-accent" : "glass hover:bg-solid"}`}>
      {live ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}<span className="max-2xl:sr-only">{live ? "Pause demo" : "Play live demo"}</span>
    </button>
  );
}
function LiveBar() {
  const { live, setLive, liveUpdate } = useApp();
  if (!live) return null;
  return (
    <div data-theme="dark" className="no-print fixed inset-x-4 bottom-4 z-20 mx-auto flex w-fit max-w-[calc(100%-32px)] items-center gap-3 rounded-full bg-[#0e1016] py-2 pr-2 pl-5 text-sm text-white shadow-float lg:left-[92px]">
      <span className="live-dot h-2.5 w-2.5 shrink-0 rounded-full bg-lime" aria-hidden /><b className="max-sm:hidden">Simulated</b>
      {liveUpdate ? <Link href={liveUpdate.href} className="truncate hover:underline">{liveUpdate.text}</Link> : <span className="truncate">Starting the factory…</span>}
      <button type="button" aria-label="Pause demo" onClick={() => setLive(false)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/15 hover:bg-white/25"><Pause size={16} /></button>
    </div>
  );
}

type Group = "order" | "customer" | "lead" | "action";
type Hit = { key: string; group: Group; title: string; detail: string; href: string; icon?: LucideIcon; name?: string; tag?: [text: string, tone: string]; end?: string };
const GROUPS: [Group | "all", string, string][] = [["all", "All", "All"], ["order", "Orders", "Orders"], ["customer", "Customers", "Customers"], ["lead", "Leads", "Leads"], ["action", "Actions", "Actions"]];
const TAG = { ok: "bg-ok-soft text-ok-ink", warn: "bg-warn-soft text-warn-ink", danger: "bg-danger-soft text-danger-ink", dark: "bg-primary text-on-primary", muted: "bg-sunken text-muted" };
const CREATE_HITS: Hit[] = CREATE.map(([href, title, detail, icon]) => ({ key: href, group: "action", title, detail, href, icon }));
const PAGE_HITS: Hit[] = [
  ...NAV.flatMap((g) => g.items.map(([href, title, icon]) => ({ key: href, group: "action" as const, title: `Open ${title.toLowerCase()}`, detail: g.title ?? "Overview", href, icon }))),
  { key: "/profile", group: "action", title: "Open my profile", detail: "Your details and photo", href: "/profile", icon: Users },
  { key: "/settings", group: "action", title: "Open settings", detail: "Organisation, team, product templates", href: "/settings", icon: Settings },
  { key: "look", group: "action", title: "Change appearance", detail: "Colours, dark mode, spacing", href: "/settings?tab=look", icon: Sparkles },
];

/** ⌘K: orders, customers, leads and every page in one list. */
function CommandPalette({ onClose }: { onClose: () => void }) {
  const { orders, buyers, leads, buyerName, promises } = useApp();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [group, setGroup] = useState<Group | "all">("all");
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    field.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);
  const { hits } = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const risk = (id: string): [string, string] => { const r = promises.get(id)?.risk; return r === "late" ? ["Late", TAG.danger] : r === "at_risk" ? ["At risk", TAG.warn] : r === "on_track" ? ["On track", TAG.ok] : ["", ""]; };
    const all: Hit[] = [
      ...orders.map((o) => { const [t, c] = risk(o.id); return { key: o.id, group: "order" as const, title: o.code, detail: `${buyerName(o.buyerId)} · ${o.description}`, href: `/orders/${o.id}`, icon: ClipboardList, tag: t ? [t, c] as [string, string] : undefined, end: money(o.quantity * o.unitPriceMinor, o.currency) }; }),
      ...buyers.map((b) => ({ key: b.id, group: "customer" as const, title: b.name, detail: `${b.city || b.country}${b.crm.contacts[0] ? ` · ${b.crm.contacts[0].name}` : ""}`, href: `/buyers?id=${b.id}`, name: b.name, tag: ["Customer", TAG.ok] as [string, string] })),
      ...leads.map((l) => ({ key: l.id, group: "lead" as const, title: l.company, detail: `${l.country} · ${l.crm.contacts[0]?.name ?? l.source}`, href: `/leads?id=${l.id}`, name: l.company, tag: [l.stage[0].toUpperCase() + l.stage.slice(1), l.stage === "won" ? TAG.ok : l.stage === "lost" ? TAG.muted : TAG.dark] as [string, string], end: money(l.valueMinor, l.currency) })),
      ...CREATE_HITS, ...PAGE_HITS,
    ];
    const found = needle
      ? all.filter((h) => `${h.title} ${h.detail}`.toLowerCase().includes(needle))
      : [...CREATE_HITS.slice(0, 2), ...PAGE_HITS.slice(0, 4), ...all.filter((h) => h.group === "order").slice(0, 3)];
    const shown = found.filter((h) => group === "all" || h.group === group).slice(0, 14);
    const order: Group[] = ["order", "customer", "lead", "action"];
    shown.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
    return { hits: shown };
  }, [q, group, orders, buyers, leads, buyerName, promises]);
  const go = (h: Hit) => { onClose(); router.push(h.href); };
  const active = Math.min(at, Math.max(hits.length - 1, 0));
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [active, hits]);
  const label: Record<Group, string> = { order: "Orders", customer: "Customers", lead: "Leads", action: "Actions" };
  return (
    <div className="no-print fixed inset-0 z-50 flex items-start justify-center bg-[rgb(20_26_50/0.28)] px-4 pt-[10vh] backdrop-blur-md" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Search" className="glass-strong w-full max-w-[640px] overflow-hidden rounded-[26px]"
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          if (e.key === "ArrowDown") { e.preventDefault(); setAt(Math.min(active + 1, hits.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt(Math.max(active - 1, 0)); }
          if (e.key === "Enter" && hits[active]) { e.preventDefault(); go(hits[active]); }
          if (e.key === "Tab") { e.preventDefault(); const i = GROUPS.findIndex((g) => g[0] === group); setGroup(GROUPS[(i + (e.shiftKey ? GROUPS.length - 1 : 1)) % GROUPS.length][0]); setAt(0); }
        }}>
        <div className="flex items-center gap-3 border-b border-line px-5 py-3.5">
          <Search size={18} aria-hidden className="shrink-0 text-muted" />
          <input ref={field} role="combobox" aria-expanded aria-controls="palette-hits" aria-activedescendant={hits[active] ? `pal-${hits[active].key}` : undefined} aria-label="Search orders, customers, leads and pages" placeholder="Search orders, customers, leads…" value={q}
            onChange={(e) => { setQ(e.target.value); setAt(0); }} className="min-w-0 flex-1 bg-transparent text-[16px] font-semibold placeholder:font-medium placeholder:text-muted focus:outline-none" />
          <span role="group" aria-label="Filter" className="flex shrink-0 gap-1 max-sm:hidden">{GROUPS.map(([k, , name]) => (
            <button key={k} type="button" tabIndex={-1} aria-pressed={group === k} onClick={() => { setGroup(k); setAt(0); field.current?.focus(); }} className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${group === k ? "bg-primary text-on-primary" : "bg-sunken text-muted hover:text-fg"}`}>{name}</button>))}</span>
        </div>
        <ul id="palette-hits" ref={list} role="listbox" aria-label="Results" className="max-h-[min(56vh,460px)] overflow-y-auto p-2">
          {hits.map((h, i) => {
            const Icon = h.icon;
            return (
              <Fragment key={h.key}>
                {(i === 0 || hits[i - 1].group !== h.group) && <li role="presentation" className="px-3 pt-2.5 pb-1 text-[12px] font-semibold text-muted">{label[h.group]}</li>}
                <li id={`pal-${h.key}`} role="option" aria-selected={i === active} onMouseMove={() => setAt(i)} onClick={() => go(h)} className={`flex cursor-pointer items-center gap-3 rounded-[16px] px-3 py-2 ${i === active ? "bg-solid shadow-[0_1px_4px_rgb(40_52_100/0.14)]" : ""}`}>
                  {h.name ? <Avatar name={h.name} size={34} /> : <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-sunken">{Icon && <Icon size={16} aria-hidden />}</span>}
                  <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{h.title}</span><span className="block truncate text-[12px] text-muted">{h.detail}</span></span>
                  {h.tag && h.tag[0] && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${h.tag[1]}`}>{h.tag[0]}</span>}
                  {h.end && <span className="shrink-0 text-[13px] font-semibold tabular-nums max-sm:hidden">{h.end}</span>}
                  {i === active && <CornerDownLeft size={14} aria-hidden className="shrink-0 text-muted" />}
                </li>
              </Fragment>);
          })}
          {!hits.length && <li role="presentation" className="px-4 py-8 text-center text-muted">Nothing matches “{q}”</li>}
        </ul>
        <div className="flex items-center gap-4 border-t border-line px-5 py-2.5 text-[12px] text-muted">
          <span className="flex items-center gap-4 max-sm:hidden"><span><kbd className="font-sans font-semibold">↑↓</kbd> Navigate</span><span><kbd className="font-sans font-semibold">↵</kbd> Open</span><span><kbd className="font-sans font-semibold">esc</kbd> Close</span><span><kbd className="font-sans font-semibold">Tab</kbd> Filter</span></span>
          <span className="ml-auto tabular-nums" role="status">{hits.length} {hits.length === 1 ? "result" : "results"}</span>
        </div>
      </div>
    </div>
  );
}

function Notifications() {
  const { notifications, dispatch } = useApp();
  const { open, setOpen, box } = usePopover();
  const unread = notifications.filter((n) => !n.read).length;
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} aria-label={`Notifications, ${unread} unread`} onClick={() => setOpen(!open)} className="glass relative grid h-11 w-11 place-items-center rounded-full transition-shadow hover:shadow-float">
        <Bell size={18} aria-hidden strokeWidth={1.5} />
        {unread > 0 && <span className="absolute top-2 right-2.5 h-2.5 w-2.5 rounded-full bg-danger ring-2 ring-white/80 dark:ring-[#1a1e29]"><span className="sr-only">{unread} unread</span></span>}
      </button>
      {open && (
        <div className="glass-strong absolute top-full right-0 mt-2 w-[min(360px,calc(100vw-32px))] overflow-hidden rounded-[24px] max-sm:-right-24">
          <div className="flex items-center justify-between px-5 py-3"><h2 className="font-semibold">Notifications</h2>{unread > 0 && <button type="button" onClick={() => dispatch({ type: "readNotifications" })} className="text-[13px] font-semibold hover:underline">Mark all read</button>}</div>
          <ul className="max-h-96 overflow-y-auto">
            {notifications.map((n) => (
              <li key={n.id} className="border-t border-line"><Link href={n.href} onClick={() => setOpen(false)} className="block px-5 py-3 hover:bg-sunken">
                <span className={n.read ? "" : "font-semibold"}>{n.title}{!n.read && <span className="sr-only"> (unread)</span>}</span>
                <span className="block text-[13px] text-muted">{n.body}</span><span className="block text-xs text-muted">{fmtDateTime(n.at)}</span>
              </Link></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
