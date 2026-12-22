"use client";

import { ChevronDown, LogOut, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { Avatar } from "@/components/ui";
import { usePopover } from "@/components/use-popover";
import { usePref } from "@/lib/prefs";
import { useSession } from "@/lib/automation/session";

/** The signed-in person in the automation console's top bar: who they are and where, a dark mode switch, and sign out. */
export function AccountMenu() {
  const { state, signOut, switchCompany } = useSession();
  const { open, setOpen, box } = usePopover();
  const [theme, setTheme] = usePref("theme");
  const [busy, setBusy] = useState(false);
  if (state.phase !== "ready") return null;
  const { name, email } = state.me.user;
  const dark = theme === "dark";
  const row = "flex min-h-11 w-full items-center gap-3 rounded-[14px] px-3 text-left text-[14px] font-semibold transition-colors hover:bg-sunken disabled:opacity-60";
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={`${name}, account menu`} onClick={() => setOpen(!open)} className="glass flex h-11 items-center gap-2 rounded-full py-1 pr-3 pl-1 text-sm font-semibold transition-shadow hover:shadow-float">
        <Avatar name={name} size={32} /><span className="max-sm:hidden">{name.split(" ")[0]}</span><ChevronDown size={14} aria-hidden className={`text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="glass-strong absolute top-full right-0 z-30 mt-2 w-[min(300px,calc(100vw-32px))] rounded-[24px] p-2">
          <div className="flex items-center gap-3 rounded-[18px] bg-sunken p-3">
            <Avatar name={name} size={48} />
            <div className="min-w-0"><p className="truncate font-semibold">{name}</p><p className="truncate text-[13px] text-muted">Exora administrator</p><p className="truncate text-[12px] text-muted">{email}</p></div>
          </div>
          {state.me.memberships.length > 1 && (
            <label className="mt-2 block px-1"><span className="mb-1 block px-2 text-[12px] font-semibold text-muted">Company</span>
              <select aria-label="Switch company" value={state.orgId} onChange={(e) => switchCompany(e.target.value)} className="field field-soft min-h-9! text-[13px]">
                {state.me.memberships.map((c) => <option key={c.orgId} value={c.orgId}>{c.orgName}</option>)}
              </select></label>
          )}
          <ul className="mt-2">
            <li><button type="button" role="switch" aria-checked={dark} onClick={() => setTheme(dark ? "" : "dark")} className={row}>
              <Moon size={17} aria-hidden strokeWidth={1.6} className="shrink-0 text-muted dark:hidden" /><Sun size={17} aria-hidden strokeWidth={1.6} className="hidden shrink-0 text-muted dark:block" />Dark mode
              <span aria-hidden className={`ml-auto h-6 w-10 rounded-full p-0.5 transition-colors ${dark ? "bg-primary" : "bg-fg/15"}`}><span className={`block h-5 w-5 rounded-full bg-solid shadow transition-transform ${dark ? "translate-x-4" : ""}`} /></span></button></li>
          </ul>
          <div className="mt-1 border-t border-line pt-1"><button type="button" disabled={busy} onClick={() => { setBusy(true); void signOut(); }} className={row}><LogOut size={17} aria-hidden strokeWidth={1.6} className="shrink-0 text-muted" />{busy ? "Signing out" : "Sign out"}</button></div>
        </div>
      )}
    </div>
  );
}
