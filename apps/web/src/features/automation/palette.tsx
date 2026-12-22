"use client";

import { FilePlus2, Search, Workflow, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useDebounced, useQuery } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import type { Page, WorkflowRow } from "@/lib/automation/types";
import { AUTOMATION_NAV } from "./nav";

type Hit = { key: string; group: "action" | "page" | "workflow"; title: string; detail: string; href: string; icon: LucideIcon };
const GROUP_NAME = { action: "Do", page: "Go to", workflow: "Workflows" } as const;

/**
 * Press ⌘K (or Ctrl+K) anywhere in the console: type a page's name to jump to it, or part of a workflow's name to open it in the builder. With nothing
 * typed it offers the things people do most. Arrow keys move, Enter goes, Escape closes. Only pages the person may open are listed.
 */
export function AutomationPalette({ onClose }: { onClose: () => void }) {
  const router = useRouter(), { can } = useSession();
  const [q, setQ] = useState(""), [at, setAt] = useState(0);
  const field = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null);
  const needle = q.trim().toLowerCase(), typed = useDebounced(needle);
  const flows = useQuery<Page<WorkflowRow>>(typed.length >= 2 ? "/workflows" : null, { limit: 6, q: typed });
  useEffect(() => {
    field.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);
  const hits = useMemo(() => {
    const pages: Hit[] = AUTOMATION_NAV.flatMap((g) => g.items.filter((i) => !i.needs || can(i.needs)).map((i) => ({ key: i.href, group: "page" as const, title: i.label, detail: g.title, href: i.href, icon: i.icon })));
    const actions: Hit[] = can("workflows.write") ? [
      { key: "new", group: "action", title: "New workflow", detail: "Start a blank one, or copy a ready-made workflow", href: "/automation/workflows?new=1", icon: FilePlus2 },
    ] : [];
    const found = (flows.data?.items ?? []).map((w) => ({ key: `w-${w.id}`, group: "workflow" as const, title: w.name, detail: `${w.status.toLowerCase()} · open in the builder`, href: `/automation/builder?workflow=${w.id}`, icon: Workflow }));
    const match = (h: Hit) => `${h.title} ${h.detail}`.toLowerCase().includes(needle);
    return needle ? [...actions.filter(match), ...pages.filter(match), ...found].slice(0, 12) : [...actions, ...pages.slice(0, 7)];
  }, [needle, can, flows.data]);
  const active = Math.min(at, Math.max(hits.length - 1, 0));
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [active, hits]);
  const go = (h: Hit) => { onClose(); router.push(h.href); };
  return (
    <div className="no-print fixed inset-0 z-50 flex items-start justify-center bg-[rgb(20_26_50/0.28)] px-4 pt-[10vh] backdrop-blur-md" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Search the automation console" className="glass-strong w-full max-w-[600px] overflow-hidden rounded-[26px]"
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          if (e.key === "ArrowDown") { e.preventDefault(); setAt(Math.min(active + 1, hits.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt(Math.max(active - 1, 0)); }
          if (e.key === "Enter" && hits[active]) { e.preventDefault(); go(hits[active]); }
        }}>
        <div className="flex items-center gap-3 border-b border-line px-5 py-3.5">
          <Search size={18} aria-hidden className="shrink-0 text-muted" />
          <input ref={field} role="combobox" aria-expanded aria-controls="auto-palette-hits" aria-activedescendant={hits[active] ? `auto-pal-${hits[active].key}` : undefined} aria-label="Search pages and workflows" placeholder="Jump to a page or find a workflow…" value={q}
            onChange={(e) => { setQ(e.target.value); setAt(0); }} className="min-w-0 flex-1 bg-transparent text-[16px] font-semibold placeholder:font-medium placeholder:text-muted focus:outline-none" />
          <kbd aria-hidden className="rounded-md bg-sunken px-1.5 py-0.5 font-sans text-[11px] font-semibold text-muted max-sm:hidden">Esc</kbd>
        </div>
        <ul id="auto-palette-hits" ref={list} role="listbox" aria-label="Results" className="max-h-[min(56vh,440px)] overflow-y-auto p-2">
          {hits.map((h, i) => {
            const Icon = h.icon;
            return (
              <Fragment key={h.key}>
                {(i === 0 || hits[i - 1]!.group !== h.group) && <li role="presentation" className="px-3 pt-2.5 pb-1 text-[12px] font-semibold text-muted">{GROUP_NAME[h.group]}</li>}
                <li id={`auto-pal-${h.key}`} role="option" aria-selected={i === active} onMouseMove={() => setAt(i)} onClick={() => go(h)} className={`flex cursor-pointer items-center gap-3 rounded-[16px] px-3 py-2 ${i === active ? "bg-solid shadow-[0_1px_4px_rgb(40_52_100/0.14)]" : ""}`}>
                  <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-sunken"><Icon size={16} aria-hidden /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{h.title}</span><span className="block truncate text-[12px] text-muted">{h.detail}</span></span>
                </li>
              </Fragment>
            );
          })}
          {!hits.length && <li role="presentation" className="px-4 py-8 text-center text-[14px] text-muted">{flows.loading ? "Searching…" : `Nothing matches “${q.trim()}”.`}</li>}
        </ul>
      </div>
    </div>
  );
}
