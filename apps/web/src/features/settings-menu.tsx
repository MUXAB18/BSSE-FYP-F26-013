"use client";

import { ArrowDown, ArrowUp, Eye, EyeOff, Lock } from "lucide-react";
import Link from "next/link";
import { Button, Panel } from "@/components/ui";
import { NAV } from "@/components/nav";
import { CARDS, DEFAULT_LAYOUT, inColumn, isLayout, moveCard, type Column } from "@/lib/home";
import { ALWAYS_SHOWN, arrange, DEFAULT_MENU, moveItem, toggleHidden } from "@/lib/menu";
import { useStored } from "@/lib/prefs";
import { useAssistantPref, useMenu } from "@/lib/settings";
import { Note, Toggle } from "./settings-ui";

const small = "grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors hover:bg-surface disabled:opacity-30 disabled:hover:bg-transparent";

/** Which pages are in the left menu and in what order, where the logo leads, and what the Home screen shows. */
export function MenuAndHome() {
  const [menu, setMenu] = useMenu();
  const [bot, setBot] = useAssistantPref();
  const [layout, setLayout] = useStored("dashboard", DEFAULT_LAYOUT, isLayout);
  const groups = NAV.map((g) => ({ ...g, items: arrange(g.items, menu) }));
  const order = groups.map((g) => g.items.map(([h]) => h));
  const pages = NAV.flatMap((g) => g.items).filter(([h]) => !menu.hidden.includes(h) || ALWAYS_SHOWN.includes(h));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
      <Panel title="Pages in your menu" sub="Hide the pages you never use and put the busy ones first. Hidden pages can still be opened from search.">
        {groups.map((g, gi) => (
          <fieldset key={gi} className="mb-4 last:mb-0">
            <legend className="mb-1.5 text-[13px] font-semibold text-muted">{g.title ?? "Start"}</legend>
            <ul className="space-y-1.5">{g.items.map(([href, label, Icon], i, all) => {
              const locked = ALWAYS_SHOWN.includes(href), shown = locked || !menu.hidden.includes(href);
              return (
                <li key={href} className="flex items-center gap-1 rounded-[18px] bg-sunken py-1 pr-1.5 pl-3">
                  <span className={`flex min-h-10 min-w-0 flex-1 items-center gap-3 ${shown ? "" : "text-muted line-through"}`}><Icon size={18} aria-hidden strokeWidth={1.6} className="shrink-0" /><span className="truncate font-medium">{label}</span></span>
                  {locked ? <span className="flex items-center gap-1 pr-2 text-[12px] text-muted"><Lock size={13} aria-hidden />Always shown</span> : (
                    <button type="button" aria-pressed={shown} aria-label={`${shown ? "Hide" : "Show"} ${label}`} onClick={() => setMenu(toggleHidden(menu, href))} className={small}>{shown ? <Eye size={17} aria-hidden /> : <EyeOff size={17} aria-hidden />}</button>
                  )}
                  <button type="button" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => setMenu({ ...menu, order: moveItem(order, href, -1) })} className={small}><ArrowUp size={16} aria-hidden /></button>
                  <button type="button" aria-label={`Move ${label} down`} disabled={i === all.length - 1} onClick={() => setMenu({ ...menu, order: moveItem(order, href, 1) })} className={small}><ArrowDown size={16} aria-hidden /></button>
                </li>
              );
            })}</ul>
          </fieldset>
        ))}
        <Button onClick={() => setMenu({ ...menu, hidden: [], order: [] })}>Show every page in the standard order</Button>
      </Panel>
      <div className="min-w-0 space-y-5">
      <Panel title="Menu and Exora AI">
        <div className="-mx-1">
          <Toggle label="Show counts" note="Late orders, approvals and follow-ups as small numbers on the menu" on={menu.badges} onChange={(badges) => setMenu({ ...menu, badges })} />
          <Toggle label="Exora AI" note="The chat button in the bottom right corner" on={bot.on} onChange={(on) => setBot({ on })} />
        </div>
        <label className="mt-3 block"><span className="mb-1.5 block px-1 font-semibold">Open this page when I sign in</span>
          <select className="field" value={pages.some(([h]) => h === menu.start) ? menu.start : DEFAULT_MENU.start} onChange={(e) => setMenu({ ...menu, start: e.target.value })}>{pages.map(([h, l]) => <option key={h} value={h}>{l}</option>)}</select>
        </label>
        <Note>The logo takes you to this page as well. Saved in this browser.</Note>
      </Panel>
      <Panel title="Home screen" sub="The cards on Home. Show, hide and reorder them here or with Customise on Home." action={<Link href="/dashboard" className="text-[13px] font-semibold underline-offset-2 hover:underline">Open Home</Link>}>
        {(["main", "side"] as const).map((c: Column) => (
          <fieldset key={c} className="mb-3 last:mb-0"><legend className="mb-1.5 text-[13px] font-semibold text-muted">{{ main: "Wide column", side: "Side column" }[c]}</legend>
            <ul className="space-y-1.5">{inColumn(layout, c).map((k, i, all) => {
              const name = (CARDS[c] as Record<string, string>)[k], shown = !layout.hidden.includes(k);
              return (
                <li key={k} className="flex items-center gap-1 rounded-[18px] bg-sunken py-1 pr-1.5 pl-3">
                  <span className={`min-w-0 flex-1 truncate font-medium ${shown ? "" : "text-muted line-through"}`}>{name}</span>
                  <button type="button" aria-pressed={shown} aria-label={`${shown ? "Hide" : "Show"} ${name}`} onClick={() => setLayout({ ...layout, hidden: shown ? [...layout.hidden, k] : layout.hidden.filter((x) => x !== k) })} className={small}>{shown ? <Eye size={17} aria-hidden /> : <EyeOff size={17} aria-hidden />}</button>
                  <button type="button" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => setLayout(moveCard(layout, c, k, -1))} className={small}><ArrowUp size={16} aria-hidden /></button>
                  <button type="button" aria-label={`Move ${name} down`} disabled={i === all.length - 1} onClick={() => setLayout(moveCard(layout, c, k, 1))} className={small}><ArrowDown size={16} aria-hidden /></button>
                </li>
              );
            })}</ul>
          </fieldset>
        ))}
        <Button className="mt-3" onClick={() => setLayout(DEFAULT_LAYOUT)}>Reset Home</Button>
      </Panel>
      </div>
    </div>
  );
}
