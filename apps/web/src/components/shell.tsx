"use client";

import {
  Bell, Calculator, CalendarDays, ChartColumn, ClipboardList, ClipboardPaste, Factory, FileCheck2, House, Link2, Menu, Moon, PanelLeftClose, PanelLeftOpen, Pause, Play, Plus, Search, Send, Settings, Sparkles, Sun, Target, TriangleAlert, Truck, Users, Wallet, Workflow, X, type LucideIcon,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { TODAY } from "@/lib/demo/catalog";
import { suggestions } from "@/lib/domain/crm-ai";
import { isOpen, nextTask } from "@/lib/domain/leads";
import { isActive } from "@/lib/domain/orders";
import { milestoneStatus } from "@/lib/domain/payments";
import { fmtDateTime } from "@/lib/format";
import { usePref } from "@/lib/prefs";
import { useApp } from "@/lib/store";
import { Avatar, btn } from "./ui";

type Item = [href: string, label: string, icon: LucideIcon];
const NAV: { title?: string; items: Item[] }[] = [
  { items: [["/dashboard", "Home", House], ["/calendar", "Calendar", CalendarDays]] },
  { title: "Sales", items: [["/crm", "CRM assistant", Sparkles], ["/leads", "Leads", Target], ["/buyers", "Customers", Users], ["/planner", "Order planner", Calculator]] },
  { title: "Work", items: [["/orders", "Orders", ClipboardList], ["/production", "Production", Factory], ["/vendors", "Vendors", Truck], ["/issues", "Issues", TriangleAlert]] },
  { title: "Follow-up", items: [["/reports", "Reports", FileCheck2], ["/delivery", "Delivery", Send], ["/automations", "Automations", Workflow], ["/connections", "Connections", Link2], ["/payments", "Payments", Wallet], ["/insights", "Insights", ChartColumn]] },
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
  const close = () => setOpen(false);
  return (
    <div className="mx-auto min-h-dvh max-w-[1720px] lg:grid lg:grid-cols-[268px_minmax(0,1fr)] mini:grid-cols-[100px_minmax(0,1fr)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-full focus:bg-surface focus:px-4 focus:py-2">Skip to content</a>
      {open && <div className="fixed inset-0 z-30 bg-black/45 lg:hidden" onClick={close} />}
      <aside id="nav" onKeyDown={(e) => e.key === "Escape" && close()} className={`no-print fixed inset-y-0 left-0 z-40 w-[280px] p-3 transition-[translate,visibility] duration-200 lg:visible lg:sticky lg:top-0 lg:h-dvh lg:w-auto lg:translate-x-0 ${open ? "visible translate-x-0" : "invisible -translate-x-full"}`}>
        <Sidebar onGo={close} />
      </aside>
      <div className="min-w-0 px-4 pb-10 sm:px-6 lg:pr-6 lg:pl-3 print:p-0">
        <TopBar onMenu={() => setOpen(true)} menuOpen={open} />
        <main id="main">{children}</main>
        <LiveBar />
      </div>
    </div>
  );
}

function Sidebar({ onGo }: { onGo: () => void }) {
  const path = usePathname();
  const { reports, leads, buyers, members, promises, orders, issues, crmAuto, delivery, links } = useApp();
  const [nav, setNav] = usePref("nav");
  const mini = nav === "mini";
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
  const pinned = buyers.filter((b) => b.favourite).slice(0, 3);
  // Labels are hidden in the narrow sidebar, so each icon gets a tooltip on hover and on keyboard focus.
  const hint = (text: string) => {
    const show = (e: { currentTarget: HTMLElement }) => { if (mini) { const r = e.currentTarget.getBoundingClientRect(); setTip({ text, top: r.top + r.height / 2 }); } };
    return { onMouseEnter: show, onFocus: show, onMouseLeave: () => setTip(null), onBlur: () => setTip(null) };
  };
  const row = (active: boolean) => `group relative flex min-h-10 items-center gap-3 rounded-full px-1.5 font-semibold transition-colors mini:min-h-11 mini:w-11 mini:p-0 mini:justify-center ${active ? "bg-primary text-on-primary" : "text-muted hover:bg-sunken hover:text-fg"}`;
  const group = "mini:rounded-full mini:bg-surface mini:p-1.5";
  return (
    <div className="flex h-full flex-col rounded-[30px] bg-surface px-3 py-4 mini:items-center mini:bg-transparent mini:px-0 mini:py-1">
      <div className="mb-3 flex items-center gap-2 px-2 mini:flex-col mini:px-0">
        <Link href="/dashboard" onClick={onGo} aria-label="Exora home" className="flex items-center gap-2 rounded-field text-[22px] font-bold tracking-tight">
          <Image src="/mark.png" alt="" width={54} height={30} priority className="dark:hidden" /><Image src="/mark-dark.png" alt="" width={54} height={30} className="hidden dark:block" /><span className="mini:hidden">Exora</span>
        </Link>
        <button type="button" aria-label={mini ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!mini} onClick={() => { setTip(null); setNav(mini ? "" : "mini"); }} {...hint("Expand")} className={`${round} ml-auto max-lg:hidden mini:ml-0 mini:bg-surface`}><PanelLeftOpen size={18} className="hidden mini:block" /><PanelLeftClose size={18} className="mini:hidden" /></button>
        <button type="button" aria-label="Close menu" onClick={onGo} className={`${round} ml-auto lg:hidden`}><X size={18} /></button>
      </div>

      <nav aria-label="Main" className="-mx-1 min-h-0 flex-1 space-y-2.5 overflow-y-auto px-1 [scrollbar-width:none]">
        {NAV.map((g, i) => (
          <div key={i} className={group}>
            {g.title && <h2 className="px-3 pb-1 text-[13px] font-semibold text-fg mini:hidden">{g.title}</h2>}
            <ul className="space-y-0.5">{g.items.map(([href, label, Icon]) => {
              const active = path.startsWith(href);
              const [n, what] = badge[href] ?? [0, ""];
              return (
                <li key={href}><Link href={href} onClick={onGo} aria-current={active ? "page" : undefined} className={row(active)} {...hint(n ? `${label}, ${n} ${what}` : label)}>
                  <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${active ? "" : "ring-1 ring-line ring-inset mini:ring-0"}`}><Icon size={18} aria-hidden /></span>
                  <span className="mini:sr-only">{label}</span>
                  {n > 0 && <span title={`${n} ${what}`} className="mr-1.5 ml-auto grid h-6 min-w-6 place-items-center rounded-full bg-accent px-1.5 text-[13px] leading-none font-bold text-on-accent mini:absolute mini:-top-0.5 mini:-right-0.5 mini:m-0 mini:h-4.5 mini:min-w-4.5 mini:px-1 mini:text-[11px]">{n}<span className="sr-only"> {what}</span></span>}
                </Link></li>);
            })}</ul>
          </div>))}
        {pinned.length > 0 && <div className={`${group} mini:hidden [@media(max-height:980px)]:hidden`}><h2 className="px-3 pb-1 text-[13px] font-semibold">Favourite customers</h2>
          <ul className="space-y-0.5">{pinned.map((b) => <li key={b.id}><Link href={`/buyers?id=${b.id}`} onClick={onGo} className="flex min-h-11 items-center gap-3 rounded-full px-1.5 text-muted hover:bg-sunken hover:text-fg"><Avatar name={b.name} photo={b.photo} size={34} /><span className="truncate">{b.name}</span></Link></li>)}</ul></div>}
      </nav>

      <div className="mt-3 space-y-2.5 mini:flex mini:flex-col mini:items-center">
        <ThemeSwitch mini={mini} />
        <div className="flex items-center gap-1 rounded-[22px] bg-sunken p-1.5 mini:flex-col mini:rounded-full mini:bg-surface">
          <Link href="/profile" onClick={onGo} aria-current={path === "/profile" ? "page" : undefined} {...hint(me.name)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[18px] p-1 hover:bg-surface mini:p-0">
            <Avatar name={me.name} photo={me.photo} size={42} /><span className="min-w-0 mini:sr-only"><span className="block truncate leading-tight font-semibold">{me.name}</span><span className="block text-[13px] text-muted">My profile</span></span>
          </Link>
          <Link href="/settings" onClick={onGo} aria-label="Settings" aria-current={path === "/settings" ? "page" : undefined} {...hint("Settings")} className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${path === "/settings" ? "bg-primary text-on-primary" : "hover:bg-surface mini:hover:bg-sunken"}`}><Settings size={18} /></Link>
        </div>
      </div>
      {tip && mini && <span role="presentation" className="pointer-events-none fixed left-[92px] z-50 -translate-y-1/2 rounded-full bg-primary px-3.5 py-2 text-[13px] font-semibold whitespace-nowrap text-on-primary shadow-float max-lg:hidden" style={{ top: tip.top }}>{tip.text}</span>}
    </div>
  );
}
const round = "grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken transition-colors hover:bg-primary hover:text-on-primary";

function ThemeSwitch({ mini }: { mini: boolean }) {
  const [theme, setTheme] = usePref("theme");
  const dark = theme === "dark";
  // Styled from the theme itself, not from React state, so it is right on the first paint after a reload.
  const side = "flex min-h-9 flex-1 items-center justify-center gap-2 rounded-full text-[13px] font-semibold mini:w-9 mini:flex-none";
  return (
    <button type="button" role="switch" aria-checked={dark} aria-label="Dark mode" title={mini ? "Light or dark" : undefined} onClick={() => setTheme(dark ? "" : "dark")} className="flex w-full rounded-full bg-sunken p-1 mini:w-auto mini:flex-col mini:bg-surface">
      <span className={`${side} bg-primary text-on-primary dark:bg-transparent dark:text-muted`}><Sun size={16} aria-hidden /><span className="mini:hidden">Light</span></span><span className={`${side} text-muted dark:bg-primary dark:text-on-primary`}><Moon size={16} aria-hidden /><span className="mini:hidden">Dark</span></span>
    </button>
  );
}

function TopBar({ onMenu, menuOpen }: { onMenu: () => void; menuOpen: boolean }) {
  return (
    <div className="no-print sticky top-0 z-20 -mx-2 mb-3 flex items-center gap-2 bg-bg px-2 py-4">
      <button type="button" aria-label="Open menu" aria-expanded={menuOpen} aria-controls="nav" onClick={onMenu} className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-surface lg:hidden"><Menu size={19} /></button>
      <GlobalSearch />
      <span className="ml-auto hidden text-[13px] whitespace-nowrap text-muted 2xl:block">Demo data, resets on reload</span>
      <LiveSwitch />
      <Notifications />
      <CreateMenu />
    </div>
  );
}

const CREATE: [href: string, label: string, note: string, icon: LucideIcon][] = [
  ["/orders/new", "New order", "From a PO or by hand", ClipboardList], ["/orders/new?paste=1", "Paste a message", "Read an order from WhatsApp or email", ClipboardPaste], ["/leads?new=1", "Add lead", "Someone who may buy", Target], ["/buyers?new=1", "Add customer", "Someone you already sell to", Users], ["/issues?new=1", "Report issue", "Something is holding up work", TriangleAlert],
];
function CreateMenu() {
  const { open, setOpen, box } = usePopover();
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${btn("primary")} h-12 px-5! max-sm:w-12 max-sm:px-0!`}><Plus size={18} aria-hidden /><span className="max-sm:sr-only">Create</span></button>
      {open && <ul className="absolute top-full right-0 mt-2 w-72 rounded-card bg-surface p-2 shadow-float">{CREATE.map(([href, label, note, Icon]) => (
        <li key={href}><Link href={href} onClick={() => setOpen(false)} className="flex items-center gap-3 rounded-[18px] p-2 hover:bg-sunken"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] bg-accent-soft"><Icon size={18} aria-hidden /></span><span><span className="block font-semibold">{label}</span><span className="block text-[13px] text-muted">{note}</span></span></Link></li>))}</ul>}
    </div>
  );
}

/** Demo only: plays a working factory so the dates, charts and reports move on their own. */
function LiveSwitch() {
  const { live, setLive } = useApp();
  return (
    <button type="button" aria-pressed={live} title="Plays simulated factory updates on the demo data" onClick={() => setLive(!live)} className={`flex h-12 shrink-0 items-center gap-2 rounded-full px-4.5 text-sm font-semibold whitespace-nowrap transition-colors max-xl:w-12 max-xl:justify-center max-xl:px-0 2xl:ml-0 xl:ml-auto ${live ? "bg-lime text-on-accent" : "bg-surface hover:bg-sunken"}`}>
      {live ? <Pause size={17} aria-hidden /> : <Play size={17} aria-hidden />}<span className="max-xl:sr-only">{live ? "Pause demo" : "Play live demo"}</span>
    </button>
  );
}
function LiveBar() {
  const { live, setLive, liveUpdate } = useApp();
  if (!live) return null;
  return (
    <div className="no-print fixed inset-x-4 bottom-4 z-20 mx-auto flex w-fit max-w-[calc(100%-32px)] items-center gap-3 rounded-full bg-[#22252b] py-2 pr-2 pl-5 text-sm text-white shadow-float lg:left-[268px]">
      <span className="live-dot h-2.5 w-2.5 shrink-0 rounded-full bg-lime" aria-hidden /><b className="max-sm:hidden">Simulated</b>
      {liveUpdate ? <Link href={liveUpdate.href} className="truncate hover:underline">{liveUpdate.text}</Link> : <span className="truncate">Starting the factory…</span>}
      <button type="button" aria-label="Pause demo" onClick={() => setLive(false)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/15 hover:bg-white/25"><Pause size={16} /></button>
    </div>
  );
}

type Hit = { key: string; kind: string; title: string; detail: string; href: string };
const CREATE_HITS: Hit[] = CREATE.map(([href, title, detail]) => ({ key: href, kind: "Create", title, detail, href }));
const SHORTCUTS: Hit[] = [
  ...CREATE_HITS, ...NAV.flatMap((g) => g.items.map(([href, title]) => ({ key: href, kind: "Page", title, detail: g.title ?? "", href }))),
  { key: "/profile", kind: "Page", title: "My profile", detail: "", href: "/profile" }, { key: "/settings", kind: "Page", title: "Settings", detail: "Organisation, team, product templates", href: "/settings" },
  { key: "look", kind: "Page", title: "Appearance", detail: "Colours, dark mode, spacing", href: "/settings?tab=look" },
];
function GlobalSearch() {
  const { orders, buyers, leads, buyerName } = useApp();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [focus, setFocus] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); field.current?.focus(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  const needle = q.trim().toLowerCase();
  const all: Hit[] = needle ? [
    ...SHORTCUTS,
    ...buyers.map((b) => ({ key: b.id, kind: "Customer", title: b.name, detail: b.crm.contacts.map((c) => c.name).join(", "), href: `/buyers?id=${b.id}` })),
    ...leads.map((l) => ({ key: l.id, kind: "Lead", title: l.company, detail: l.crm.contacts.map((c) => c.name).join(", "), href: `/leads?id=${l.id}` })),
    ...orders.map((o) => ({ key: o.id, kind: "Order", title: o.code, detail: `${buyerName(o.buyerId)}, ${o.description} ${o.buyerPoNo}`, href: `/orders/${o.id}` })),
  ] : CREATE_HITS;
  const hits = all.filter((h) => `${h.title} ${h.detail}`.toLowerCase().includes(needle)).slice(0, 8);
  const open = focus && (!!needle || hits.length > 0);
  const go = (h: Hit) => { setQ(""); setAt(0); field.current?.blur(); router.push(h.href); };
  return (
    <div className="relative w-full max-w-lg" onFocus={() => setFocus(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setQ(""); setAt(0); setFocus(false); } }}>
      <Search size={17} aria-hidden className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-muted" />
      <input ref={field} role="combobox" aria-keyshortcuts="Meta+K Control+K" aria-expanded={open} aria-controls="hits" aria-activedescendant={open && hits[at] ? `hit-${hits[at].key}` : undefined} aria-label="Search or jump to a page" placeholder="Search or jump to a page"
        className="h-12 w-full rounded-full bg-surface pr-16 pl-11 max-sm:pr-4 text-ellipsis placeholder:text-muted" value={q}
        onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(i + 1, hits.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === "Enter" && hits[at]) go(hits[at]);
          if (e.key === "Escape") { if (q) setQ(""); else field.current?.blur(); }
        }} />
      {!q && <kbd aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rounded-full bg-sunken px-2.5 py-1 font-sans text-[12px] text-muted max-sm:hidden">⌘ K</kbd>}
      {open && (
        <ul id="hits" role="listbox" aria-label="Results" className="absolute top-full left-0 mt-2 w-[min(440px,calc(100vw-32px))] overflow-hidden rounded-card bg-surface p-1.5 shadow-float">
          {hits.map((h, i) => (
            <li key={h.key} id={`hit-${h.key}`} role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => go(h)} onMouseEnter={() => setAt(i)} className={`flex cursor-pointer items-center gap-3 rounded-[18px] px-3 py-2 ${i === at ? "bg-sunken" : ""}`}>
              <span className="min-w-0 flex-1"><span className="block font-medium">{h.title}</span><span className="block truncate text-[13px] text-muted">{h.detail}</span></span><span className="text-[13px] text-muted">{h.kind}</span>
            </li>
          ))}
          {!hits.length && <li className="px-3 py-3 text-muted">Nothing matches “{q}”</li>}
        </ul>
      )}
    </div>
  );
}

function Notifications() {
  const { notifications, dispatch } = useApp();
  const { open, setOpen, box } = usePopover();
  const unread = notifications.filter((n) => !n.read).length;
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} aria-label={`Notifications, ${unread} unread`} onClick={() => setOpen(!open)} className="relative grid h-12 w-12 place-items-center rounded-full bg-surface hover:bg-sunken">
        <Bell size={19} aria-hidden />
        {unread > 0 && <span className="absolute top-1 right-1 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-accent px-1 text-[11px] font-semibold text-on-accent">{unread}</span>}
      </button>
      {open && (
        <div className="absolute top-full right-0 mt-1.5 w-[min(340px,calc(100vw-32px))] overflow-hidden rounded-card bg-surface shadow-float max-sm:-right-12">
          <div className="flex items-center justify-between px-4 py-2.5"><h2 className="font-semibold">Notifications</h2>{unread > 0 && <button type="button" onClick={() => dispatch({ type: "readNotifications" })} className="text-[13px] font-semibold hover:underline">Mark all read</button>}</div>
          <ul className="max-h-96 overflow-y-auto">
            {notifications.map((n) => (
              <li key={n.id} className="border-t border-line"><Link href={n.href} onClick={() => setOpen(false)} className="block px-4 py-3 hover:bg-sunken">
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
