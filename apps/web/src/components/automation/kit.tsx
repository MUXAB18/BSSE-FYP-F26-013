"use client";

import { ChevronLeft, ChevronRight, CircleAlert, LoaderCircle, Lock, RefreshCw, Search, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ApiError } from "@/lib/automation/api";
import { errorText, type ListState } from "@/lib/automation/hooks";
import { titleCase } from "@/lib/automation/format";
import { Button, Empty, Modal, Pill } from "../ui";

type Tone = "ok" | "warn" | "danger" | "info" | "muted";
const STATUS: Record<string, Tone> = {
  COMPLETED: "ok", ACTIVE: "ok", APPROVED: "ok", SUCCEEDED: "ok", DELIVERED: "ok", PROCESSED: "ok", FIRED: "ok", ACCEPTED: "ok", CONNECTED: "ok", connected: "ok", RESOLVED: "ok", STARTING: "info",
  RUNNING: "info", QUEUED: "info", RECEIVED: "info", DRAINING: "warn", PENDING: "warn", WAITING_APPROVAL: "warn", RETRYING: "warn", PAUSED: "warn", DRAFT: "muted", LEASED: "info", SKIPPED: "muted", SUCCESS: "ok", MATCHED: "info", IGNORED: "muted",
  FAILED: "danger", DEAD: "danger", TIMED_OUT: "danger", REJECTED: "danger", UNRESPONSIVE: "danger", MISSED: "danger", RATE_LIMITED: "warn", DENIED: "danger", ERROR: "danger",
  CANCELLED: "muted", ARCHIVED: "muted", EXPIRED: "muted", STOPPED: "muted", DISCARDED: "muted", disconnected: "muted",
  // AI agents: a model server that answers, one that does not, one nobody has checked; a step the framework refused; a switched-off agent.
  UP: "ok", DOWN: "danger", UNKNOWN: "muted", OK: "ok", INACTIVE: "muted", CHANGES_REQUESTED: "warn",
};
export const toneOf = (status: string): Tone => STATUS[status] ?? STATUS[status.toUpperCase()] ?? "muted";
/** One badge for every status the API reports. The colour is never the only signal: the word is always there. */
export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return <Pill tone={toneOf(status)}>{label ?? titleCase(status)}</Pill>;
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden className={`block animate-pulse rounded-md bg-sunken ${className}`} />;
}
export function SkeletonRows({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div role="status" aria-label="Loading" className="space-y-1 px-3 py-2">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="grid items-center gap-4 py-2.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {Array.from({ length: cols }, (_, c) => <Skeleton key={c} className={`h-4 ${c === 0 ? "w-4/5" : "w-3/5"}`} />)}
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/** A failed request, said in words. A 403 is explained as a permission, not shown as a fault. */
export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const denied = error instanceof ApiError && error.status === 403;
  const Icon = denied ? Lock : CircleAlert;
  return (
    <div role="alert" className={`flex flex-col items-center gap-2 text-center ${compact ? "px-4 py-6" : "px-5 py-12"}`}>
      <Icon size={22} aria-hidden className={denied ? "text-muted" : "text-danger"} />
      <p className="font-medium">{denied ? "Your role cannot see this" : "This could not be loaded"}</p>
      <p className="max-w-md text-[13px] text-muted">{denied ? "Ask a company owner for access if you need it." : errorText(error)}</p>
      {onRetry && !denied && <Button onClick={onRetry} className="mt-1"><RefreshCw size={15} aria-hidden />Try again</Button>}
    </div>
  );
}

/** Previous / next for a cursor list. The API pages by cursor, so there is no page count: only whether there is another page. */
export function Pager({ list, noun = "rows" }: { list: Pick<ListState<unknown>, "page" | "hasNext" | "hasPrev" | "next" | "prev" | "items" | "refreshing"> & { loading: boolean }; noun?: string }) {
  if (list.loading || (!list.hasNext && !list.hasPrev)) return list.loading ? null : <p className="px-4 py-3 text-[13px] text-muted" role="status">{list.items.length} {noun}</p>;
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-3 border-t border-line px-4 py-3">
      <p className="text-[13px] text-muted" role="status">Page {list.page} · {list.items.length} {noun}{list.refreshing && <LoaderCircle size={13} aria-label="Refreshing" className="ml-2 inline animate-spin" />}</p>
      <div className="flex gap-2">
        <Button disabled={!list.hasPrev} onClick={list.prev} aria-label="Previous page" className="min-h-9! px-3!"><ChevronLeft size={16} aria-hidden />Previous</Button>
        <Button disabled={!list.hasNext} onClick={list.next} aria-label="Next page" className="min-h-9! px-3!">Next<ChevronRight size={16} aria-hidden /></Button>
      </div>
    </nav>
  );
}

export interface Column<T> { key: string; header: ReactNode; cell: (row: T) => ReactNode; className?: string; hideBelow?: "sm" | "md" | "lg" }
const HIDE = { sm: "max-sm:hidden", md: "max-md:hidden", lg: "max-lg:hidden" };
/**
 * A table of real records with loading, error and empty states and (when given a cursor list) paging. Wide tables scroll sideways on a
 * phone instead of squeezing; less important columns drop out on narrow screens. A clickable row is also reachable with the keyboard.
 */
export function DataTable<T>({ caption, columns, list, rowKey, onRow, empty, rows }: {
  caption: string; columns: Column<T>[]; rowKey: (r: T) => string; onRow?: (r: T) => void; empty: ReactNode;
  list?: ListState<T>; rows?: { items: T[]; loading: boolean; error: unknown; reload: () => void };
}) {
  const s = list ?? { items: rows!.items, loading: rows!.loading, error: rows!.error, reload: rows!.reload };
  if (s.error && !s.items.length) return <ErrorState error={s.error} onRetry={s.reload} />;
  if (s.loading) return <SkeletonRows cols={Math.min(columns.length, 6)} />;
  if (!s.items.length) return <>{empty}</>;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-[14px]">
          <caption className="sr-only">{caption}</caption>
          <thead><tr>{columns.map((c) => <th key={c.key} scope="col" className={`th ${c.hideBelow ? HIDE[c.hideBelow] : ""}`}>{c.header}</th>)}</tr></thead>
          <tbody>
            {s.items.map((r) => (
              <tr key={rowKey(r)} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? "cursor-pointer hover:bg-sunken/70 focus-within:bg-sunken/70" : ""}>
                {columns.map((c, i) => <td key={c.key} className={`td ${c.hideBelow ? HIDE[c.hideBelow] : ""} ${c.className ?? ""}`}>{i === 0 && onRow ? <RowLink onGo={() => onRow(r)}>{c.cell(r)}</RowLink> : c.cell(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list && <Pager list={list} />}
    </>
  );
}
/** The first cell of a clickable row is a real button, so keyboard and screen-reader users can open it. */
function RowLink({ onGo, children }: { onGo: () => void; children: ReactNode }) {
  return <button type="button" onClick={(e) => { e.stopPropagation(); onGo(); }} className="text-left font-semibold hover:underline focus-visible:underline">{children}</button>;
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) { return <Empty title={title}>{children}</Empty>; }

export function SearchField({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  return (
    <label className="relative block min-w-[200px] flex-1 sm:max-w-xs">
      <span className="sr-only">{label}</span>
      <Search size={16} aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="field field-soft pl-10" />
    </label>
  );
}
export function SelectField({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [value: string, text: string][] }) {
  return (
    <label className="block">
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className="field field-soft w-auto min-w-[130px] pr-8">
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );
}
export function DateField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-[13px] text-muted">
      <span>{label}</span>
      <input type="date" value={value} onChange={(e) => onChange(e.target.value)} className="field field-soft w-auto" />
    </label>
  );
}
export function Toolbar({ children }: { children: ReactNode }) { return <div className="flex flex-wrap items-center gap-2 px-4 pb-3">{children}</div>; }

/** A small headline figure. Smaller and flatter than a card on purpose: the number is the point. */
/** A headline number, drawn like the cards on the Exora dashboard: a round icon and a muted label, then the figure. With `href` the whole card is a link to where the number comes from. */
export function Stat({ label, value, note, tone, icon: Icon, href }: { label: string; value: ReactNode; note?: ReactNode; tone?: "danger" | "warn" | "ok"; icon?: LucideIcon; href?: string }) {
  const body = (
    <>
      <div className="flex items-center gap-2.5">
        {Icon && <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sunken"><Icon size={15} /></span>}
        <p className="min-w-0 flex-1 truncate text-[13px] font-semibold text-muted">{label}</p>
      </div>
      <p className={`figure mt-3 text-[30px] font-semibold tabular-nums ${tone === "danger" ? "text-danger-ink" : tone === "warn" ? "text-warn-ink" : tone === "ok" ? "text-ok-ink" : ""}`}>{value}</p>
      {note && <p className="mt-2 truncate text-[12px] text-muted">{note}</p>}
    </>
  );
  const box = "block min-w-0 rounded-card bg-surface p-4";
  return href ? <Link href={href} className={`${box} transition-shadow hover:shadow-float`}>{body}</Link> : <div className={box}>{body}</div>;
}
export function StatSkeleton() { return <div className="rounded-card bg-surface p-4"><Skeleton className="h-8 w-1/2 rounded-full" /><Skeleton className="mt-3 h-7 w-2/5" /></div>; }

/** Asks before something that cannot be undone. The button shows progress, and a refusal from the API is shown inside the dialog. */
export function Confirm({ title, children, confirm, danger, onConfirm, onClose }: { title: string; children: ReactNode; confirm: string; danger?: boolean; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await onConfirm(); onClose(); } catch (e) { setErr(errorText(e)); setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <div className="text-[14px] text-muted">{children}</div>
      {err && <p role="alert" className="mt-3 rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant={danger ? "danger" : "primary"} onClick={go} disabled={busy}>{busy && <LoaderCircle size={15} aria-hidden className="animate-spin" />}{confirm}</Button>
      </div>
    </Modal>
  );
}

export interface MenuItem { label: string; onSelect: () => void; danger?: boolean; hidden?: boolean }
/** A "…" menu for the actions on one row. Opens with Enter or click, closes with Escape or a click elsewhere, and returns focus to its button. */
export function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const shown = items.filter((i) => !i.hidden);
  if (!shown.length) return null;
  return (
    <div className="relative inline-block text-left" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={(e) => { e.stopPropagation(); setOpen(!open); }} className="grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-sunken hover:text-fg">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="currentColor"><circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" /></svg>
      </button>
      {open && (
        <ul role="menu" aria-label={label} className="glass-strong absolute right-0 z-30 mt-1 w-52 rounded-[18px] p-1.5">
          {shown.map((i) => (
            <li key={i.label} role="none"><button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); setOpen(false); i.onSelect(); }} className={`w-full rounded-[12px] px-3 py-2 text-left text-[14px] hover:bg-sunken ${i.danger ? "text-danger-ink" : ""}`}>{i.label}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
