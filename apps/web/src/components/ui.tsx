"use client";

import {
  AlarmClock, BadgeCheck, Camera, Check, CircleDashed, CircleX, Clock, LoaderCircle, PauseCircle, Ship, TriangleAlert, X, type LucideIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { MilestoneStatus, OrderStatus, Risk } from "@/lib/types";

type Tone = "ok" | "warn" | "danger" | "info" | "muted";
const TONE: Record<Tone, string> = {
  ok: "bg-ok-soft text-ok-ink", warn: "bg-warn-soft text-warn-ink", danger: "bg-danger-soft text-danger-ink",
  info: "bg-info-soft text-info-ink", muted: "bg-sunken text-muted",
};
export function Pill({ tone, icon: Icon, children }: { tone: Tone; icon?: LucideIcon; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs leading-none font-semibold tracking-normal whitespace-nowrap ${TONE[tone]}`}>
      {Icon && <Icon size={13} aria-hidden />}{children}
    </span>
  );
}

const RISK: Record<Risk, [Tone, LucideIcon, string]> = {
  on_track: ["ok", Check, "On track"], at_risk: ["warn", TriangleAlert, "At risk"], late: ["danger", AlarmClock, "Late"],
};
export function RiskPill({ risk }: { risk: Risk }) {
  const [tone, icon, label] = RISK[risk];
  return <Pill tone={tone} icon={icon}>{label}</Pill>;
}
export const ORDER_STATUS: Record<OrderStatus, [Tone, LucideIcon, string]> = {
  draft: ["muted", CircleDashed, "Draft"], confirmed: ["info", Check, "Confirmed"], in_production: ["info", LoaderCircle, "In production"],
  ready_to_ship: ["ok", BadgeCheck, "Ready to ship"], shipped: ["ok", Ship, "Shipped"], closed: ["muted", Check, "Closed"],
  on_hold: ["warn", PauseCircle, "On hold"], cancelled: ["muted", CircleX, "Cancelled"],
};
export function StatusPill({ status }: { status: OrderStatus }) {
  const [tone, icon, label] = ORDER_STATUS[status];
  return <Pill tone={tone} icon={icon}>{label}</Pill>;
}
const PAY: Record<MilestoneStatus, [Tone, LucideIcon, string]> = {
  pending: ["muted", Clock, "Pending"], due: ["warn", Clock, "Due"], overdue: ["danger", CircleX, "Overdue"],
  partially_paid: ["info", LoaderCircle, "Partly paid"], paid: ["ok", Check, "Paid"],
};
export function PayPill({ status }: { status: MilestoneStatus }) {
  const [tone, icon, label] = PAY[status];
  return <Pill tone={tone} icon={icon}>{label}</Pill>;
}

export function Button({ variant = "secondary", className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  return <button type="button" {...p} className={`${btn(variant)} ${className}`} />;
}
export const btn = (variant: "primary" | "secondary" | "danger" | "ghost" = "secondary") =>
  `inline-flex min-h-[42px] items-center justify-center gap-2 rounded-full px-4.5 py-2 text-sm font-semibold whitespace-nowrap transition-colors duration-150 disabled:opacity-50 ${{
    primary: "bg-primary text-on-primary hover:bg-primary-hover",
    secondary: "bg-surface ring-1 ring-white/80 ring-inset shadow-[0_1px_2px_rgb(40_52_100/0.08)] backdrop-blur-md hover:bg-solid dark:ring-line",
    danger: "bg-surface text-danger-ink ring-1 ring-white/80 ring-inset hover:bg-danger-soft dark:ring-line",
    ghost: "hover:bg-sunken",
  }[variant]}`;

/** The top bar offers a slot where the page title sits next to search and the profile, as in the reference design. */
export const TitleSlot = createContext<HTMLElement | null>(null);
const never = () => () => {};
export function PageHeader({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  // The slot is only known on the client, so the first (hydrating) render must match the server's inline header.
  const mounted = useSyncExternalStore(never, () => true, () => false);
  const slot = useContext(TitleSlot);
  // A short subtitle sits beside the title in the top bar; a long one goes below, so the bar never grows or truncates it.
  const short = typeof sub === "string" ? sub.length <= 64 : !!sub;
  const head = (
    <div className="flex min-w-0 items-baseline gap-x-3">
      <h1 className="max-w-full shrink-0 truncate text-[18px] leading-tight font-semibold tracking-tight whitespace-nowrap sm:text-[23px]">{title}</h1>
      {sub && short && <p className="truncate text-[13px] text-muted max-md:hidden">{sub}</p>}
    </div>
  );
  if (mounted && slot) {
    const long = sub && !short;
    return <>{createPortal(head, slot)}{(children || long) && <header className="mb-5 flex max-w-full min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3">{long ? <p className="max-w-2xl text-[13px] text-muted">{sub}</p> : <span />}{children && <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{children}</div>}</header>}</>;
  }
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0"><h1 className="text-[21px] leading-tight font-semibold tracking-tight sm:text-[23px]">{title}</h1>{sub && <p className="mt-1 max-w-2xl text-[13px] text-muted">{sub}</p>}</div>
      {children && <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

export function Panel({ title, sub, action, children, className = "", flush }: { title?: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={`min-w-0 rounded-card bg-surface ${flush ? "overflow-hidden pb-1" : ""} ${className}`}>
      {title && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-5 pt-5 pb-3">
          <div><h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>{sub && <p className="text-[13px] text-muted">{sub}</p>}</div>
          {action}
        </div>
      )}
      <div className={flush ? "" : `px-5 pb-5 ${title ? "" : "pt-5"}`}>{children}</div>
    </section>
  );
}

export function Meter({ value, label, tone = "chart-1" }: { value: number; label: string; tone?: "chart-1" | "chart-2" }) {
  return (
    <div role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} aria-label={label} className="h-1.5 w-full overflow-hidden rounded-full bg-sunken">
      <div className={`h-full rounded-full transition-[width] duration-500 ${tone === "chart-1" ? "bg-chart-1" : "bg-chart-2"}`} style={{ width: `${value}%` }} />
    </div>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (p: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean; className: string }) => ReactNode }) {
  const id = useId();
  const note = error || hint;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">{label}</label>
      {children({ id, className: "field", "aria-invalid": error ? true : undefined, "aria-describedby": note ? `${id}-n` : undefined })}
      {note && <p id={`${id}-n`} className={`mt-1 text-[13px] ${error ? "text-danger-ink" : "text-muted"}`}>{note}</p>}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}
      className={`glass-strong m-auto max-h-[90dvh] w-[calc(100%-32px)] overflow-y-auto rounded-card p-0 ${wide ? "max-w-2xl" : "max-w-md"}`}>
      <div className="p-6">
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 id={id} className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="-m-1.5 rounded-field p-1.5 text-muted hover:bg-sunken"><X size={18} /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="px-5 py-12 text-center"><p className="font-medium">{title}</p>{children && <div className="mx-auto mt-1 max-w-sm text-muted">{children}</div>}</div>;
}

export function Tabs<T extends string>({ value, onChange, items, label, inset }: { value: T; onChange: (v: T) => void; items: [T, string][]; label: string; inset?: boolean }) {
  return (
    <div role="group" aria-label={label} className={`inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full p-1 ${inset ? "bg-sunken" : "bg-surface ring-1 ring-white/80 backdrop-blur-md dark:ring-line"}`}>
      {items.map(([k, text]) => (
        <button key={k} type="button" aria-pressed={value === k} onClick={() => onChange(k)}
          className={`min-h-8 rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap transition-colors ${value === k ? "bg-solid text-fg shadow-[0_1px_3px_rgb(40_52_100/0.18)]" : "text-muted hover:text-fg"}`}>{text}</button>
      ))}
    </div>
  );
}

const AVATAR = ["bg-peach text-on-accent", "bg-lime text-on-accent", "bg-coral text-on-accent", "bg-sky text-on-accent", "bg-accent text-on-accent"];
/** The photo if there is one, otherwise initials on a colour that always stays the same for that name. */
export function Avatar({ name, photo, size = 40, className = "" }: { name: string; photo?: string; size?: number; className?: string }) {
  const box = { width: size, height: size, borderRadius: size };
  // eslint-disable-next-line @next/next/no-img-element -- a local preview of a file the user picked, nothing to optimise
  if (photo) return <img src={photo} alt="" className={`shrink-0 object-cover ${className}`} style={box} />;
  const words = name.replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const initials = (words[0]?.[0] ?? "?") + (words.length > 1 ? words[1][0] : "");
  const tone = AVATAR[[...name].reduce((t, c) => t + c.charCodeAt(0), 0) % AVATAR.length];
  return <span aria-hidden className={`inline-grid shrink-0 place-items-center font-semibold uppercase ${tone} ${className}`} style={{ ...box, fontSize: size * 0.36 }}>{initials}</span>;
}

/** An avatar with a camera button. The picture stays in this browser tab. */
export function PhotoPicker({ name, photo, size, onPick }: { name: string; photo?: string; size: number; onPick: (url: string) => void }) {
  return (
    <label className="relative block shrink-0 cursor-pointer" style={{ width: size, height: size }} title={photo ? "Change photo" : "Add photo"}>
      <Avatar name={name} photo={photo} size={size} />
      <input type="file" accept="image/*" aria-label={`${photo ? "Change" : "Add"} photo of ${name}`} className="peer sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f?.type.startsWith("image/")) onPick(URL.createObjectURL(f)); }} />
      <span aria-hidden className="absolute -right-1.5 -bottom-1.5 grid h-9 w-9 place-items-center rounded-full bg-primary text-on-primary ring-4 ring-surface peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-primary"><Camera size={16} /></span>
    </label>
  );
}

/** Progress drawn as a row of stitches. */
export function Stitches({ value, label, count = 48, className = "h-8" }: { value: number; label: string; count?: number; className?: string }) {
  const on = Math.round((value / 100) * count);
  return (
    <div role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} className={`flex w-full items-center justify-between ${className}`}>
      {Array.from({ length: count }, (_, i) => <span key={i} className={`w-[3px] rounded-full ${i < on ? "h-full bg-fg" : "h-1/2 bg-field/45"}`} />)}
    </div>
  );
}
export const iconBtn = "inline-grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken text-fg transition-colors hover:bg-primary hover:text-on-primary";
/** Filter chips that can be switched on and off one by one. */
export const chip = (on: boolean) => `inline-flex min-h-[42px] items-center gap-2 rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors ${on ? "bg-primary text-on-primary" : "bg-surface text-muted hover:text-fg"}`;
/** A coloured tile with one big number. */
/** A headline number. The colour class only tints a small dot; the card itself stays glass (black when it is the primary tile). */
export function Tile({ label, value, note, cls }: { label: string; value: ReactNode; note?: ReactNode; cls: string }) {
  const dark = cls.includes("bg-primary");
  const dot = cls.match(/bg-(?!primary)[a-z-]+/)?.[0] ?? "bg-fg/30";
  return (
    <div className={`rounded-card p-5 ${dark ? "bg-primary text-on-primary" : "bg-surface"}`}>
      <p className="flex items-center gap-2 text-[13px] font-semibold"><span aria-hidden className={`h-2.5 w-2.5 rounded-full ${dark ? "bg-accent" : dot}`} />{label}</p>
      <p className="figure mt-4 text-[36px] leading-none font-semibold tabular-nums">{value}</p>
      {note && <p className={`mt-2 text-[13px] ${dark ? "opacity-70" : "text-muted"}`}>{note}</p>}
    </div>
  );
}
