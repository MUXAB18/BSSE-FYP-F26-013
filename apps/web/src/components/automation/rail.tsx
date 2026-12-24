"use client";

import { CirclePlus, House, Moon, Sun, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useState } from "react";
import { AUTOMATION_NAV, isActive } from "@/features/automation/nav";
import { useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import type { Queue } from "@/lib/automation/types";
import { usePref } from "@/lib/prefs";

/**
 * The automation console's navigation: the same floating icon rail as the Exora app (labels unfold when the pointer or keyboard focus is in it, a
 * tooltip names each icon, a count shows on what needs attention), and a labelled drawer on a phone. The class strings are the app rail's own, so the two
 * look and move alike.
 */
const LBL = "whitespace-nowrap max-lg:hidden lg:opacity-0 lg:transition-opacity lg:duration-200 lg:group-hover/rail:opacity-100 lg:group-hover/rail:delay-100 lg:group-focus-within/rail:opacity-100";
const GROW = "lg:transition-[width,background-color,box-shadow] lg:group-hover/rail:bg-solid/92 lg:group-hover/rail:shadow-float lg:group-focus-within/rail:bg-solid/92 lg:backdrop-blur-xl lg:overflow-x-hidden lg:duration-300 lg:ease-[cubic-bezier(0.22,1,0.36,1)] lg:delay-150 lg:group-hover/rail:w-[232px] lg:group-hover/rail:delay-0 lg:group-focus-within/rail:w-[232px] lg:group-focus-within/rail:delay-0";
const ROW = (active: boolean) => `relative flex h-11 w-full items-center gap-3 overflow-hidden rounded-full px-2 font-semibold transition-[background-color,box-shadow,color] duration-300 lg:px-0 lg:pl-3 ${active ? "bg-solid text-fg shadow-[0_2px_8px_rgb(40_52_100/0.2)]" : "text-muted hover:bg-sunken hover:text-fg"}`;
const TOOL = "flex h-11 items-center gap-3 overflow-hidden rounded-full font-semibold text-muted transition-[background-color,color,box-shadow] duration-300 hover:bg-sunken hover:text-fg max-lg:w-11 max-lg:justify-center lg:w-full lg:pl-3";

export function AutomationRail({ onGo }: { onGo: () => void }) {
  const path = usePathname(), { can, state } = useSession();
  const automationOnly = state.phase === "ready" && !!state.me.automationOnly;
  const [theme, setTheme] = usePref("theme");
  const [tip, setTip] = useState<{ text: string; top: number } | null>(null);
  const queue = useQuery<Queue>(can("operations.read") ? "/queue" : null, undefined, { poll: 30_000 });
  const dark = theme === "dark";
  const badge: Record<string, [n: number, what: string]> = {
    "/automation/approvals": [queue.data?.pendingApprovals ?? 0, "waiting for a decision"],
    "/automation/queue": [queue.data?.unresolvedDeadLetters ?? 0, "dead letters to look at"],
  };
  const groups = AUTOMATION_NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.tool && !i.hidden && (!i.needs || can(i.needs))) })).filter((g) => g.items.length);
  const tools = AUTOMATION_NAV.flatMap((g) => g.items).filter((i) => i.tool && (!i.needs || can(i.needs)));
  // The two icons above the rail get a tooltip; the rail itself unfolds its labels, so its items do not need one.
  const hint = (text: string) => {
    const show = (e: { currentTarget: HTMLElement }) => { const r = e.currentTarget.getBoundingClientRect(); setTip({ text, top: r.top + r.height / 2 }); };
    return { onMouseEnter: show, onFocus: show, onMouseLeave: () => setTip(null), onBlur: () => setTip(null) };
  };
  return (
    <div className="group/rail flex h-full flex-col gap-3 p-3 lg:items-start lg:py-4 lg:pr-0 lg:pl-4">
      <div className="flex items-center gap-3 px-1 lg:flex-col lg:px-0">
        <Link href="/automation" onClick={onGo} aria-label="Automation overview" {...hint("Automation")} className="grid h-12 w-12 shrink-0 place-items-center rounded-[16px] bg-primary text-on-primary shadow-[0_6px_16px_-4px_rgb(14_16_22/0.5)] lg:ml-1">
          <span className="relative text-[24px] leading-none font-extrabold tracking-tighter">E<span aria-hidden className="absolute -top-0.5 -right-1.5 h-2 w-2 rounded-full bg-accent" /></span>
        </Link>
        <span className="text-lg font-bold tracking-tight lg:hidden">Exora Automation</span>
        <button type="button" aria-label="Close menu" onClick={onGo} className="glass ml-auto grid h-10 w-10 place-items-center rounded-full lg:hidden"><X size={18} /></button>
        {can("workflows.write") && (
          <Link href="/automation/workflows?new=1" onClick={onGo} aria-label="New workflow" {...hint("New workflow")} className="glass grid h-11 w-11 place-items-center rounded-full transition-shadow hover:shadow-float max-lg:hidden lg:ml-1.5"><CirclePlus size={22} aria-hidden strokeWidth={1.5} /></Link>
        )}
      </div>

      <nav aria-label="Automation" className={`glass min-h-0 flex-1 overflow-y-auto rounded-[28px] p-1.5 [scrollbar-width:none] lg:w-14 lg:rounded-[28px] ${GROW}`}>
        {groups.map((g, i) => (
          <Fragment key={g.title}>
            {i > 0 && <div aria-hidden className="mx-3 my-1.5 h-px bg-line lg:mx-2.5" />}
            <h2 className="px-3 pt-1 pb-1 text-[12px] font-semibold tracking-wide text-muted uppercase lg:hidden">{g.title}</h2>
            <ul className="space-y-0.5">{g.items.map((it) => {
              const active = isActive(path, it.href), Icon = it.icon, [n, what] = badge[it.href] ?? [0, ""];
              return (
                <li key={it.href}><Link href={it.href} onClick={onGo} aria-current={active ? "page" : undefined} className={ROW(active)}>
                  <Icon size={19} aria-hidden strokeWidth={1.5} className="shrink-0" />
                  <span className={`text-[14px] max-lg:inline ${LBL.replace("max-lg:hidden ", "")}`}>{it.label}</span>
                  {it.soon && <span className={`ml-auto rounded-full bg-sunken px-2 py-0.5 text-[11px] font-semibold lg:mr-3 ${LBL.replace("max-lg:hidden ", "")}`}>Soon</span>}
                  {n > 0 && <><span aria-hidden className="absolute top-0.5 left-[27px] grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] leading-none font-bold text-on-accent transition-opacity duration-200 max-lg:hidden lg:group-hover/rail:opacity-0 lg:group-focus-within/rail:opacity-0">{n}</span>
                    <span title={`${n} ${what}`} className="ml-auto grid h-6 min-w-6 place-items-center rounded-full bg-accent px-1.5 text-[13px] leading-none font-bold text-on-accent lg:mr-3 lg:opacity-0 lg:transition-opacity lg:duration-200 lg:group-hover/rail:opacity-100 lg:group-hover/rail:delay-100 lg:group-focus-within/rail:opacity-100">{n}<span className="sr-only"> {what}</span></span></>}
                </Link></li>);
            })}</ul>
          </Fragment>))}
      </nav>

      <div className={`glass flex items-center gap-1 rounded-[28px] p-1.5 lg:w-14 lg:flex-col lg:items-stretch ${GROW}`}>
        <button type="button" role="switch" aria-checked={dark} aria-label="Dark mode" onClick={() => setTheme(dark ? "" : "dark")} className={TOOL}>
          <Moon size={19} aria-hidden strokeWidth={1.5} className="shrink-0 max-lg:mx-auto dark:hidden" /><Sun size={19} aria-hidden strokeWidth={1.5} className="hidden shrink-0 max-lg:mx-auto dark:block" /><span className={`text-[14px] ${LBL}`}>Dark mode</span>
        </button>
        {tools.map((t) => { const Icon = t.icon, on = isActive(path, t.href); return (
          <Link key={t.href} href={t.href} onClick={onGo} aria-label={t.label} aria-current={on ? "page" : undefined} className={`${TOOL} ${on ? "bg-solid text-fg shadow-[0_2px_8px_rgb(40_52_100/0.2)]" : ""}`}><Icon size={19} aria-hidden strokeWidth={1.5} className="shrink-0 max-lg:mx-auto" /><span className={`text-[14px] ${LBL}`}>{t.label}</span></Link>); })}
        {!automationOnly && <Link href="/dashboard" onClick={onGo} aria-label="Back to the Exora app" className={TOOL}><House size={19} aria-hidden strokeWidth={1.5} className="shrink-0 max-lg:mx-auto" /><span className={`text-[14px] ${LBL}`}>Exora app</span></Link>}
      </div>
      {tip && <span role="presentation" className="pointer-events-none fixed left-[86px] z-50 -translate-y-1/2 rounded-full bg-primary px-3.5 py-2 text-[13px] font-semibold whitespace-nowrap text-on-primary shadow-float max-lg:hidden" style={{ top: tip.top }}>{tip.text}</span>}
    </div>
  );
}
