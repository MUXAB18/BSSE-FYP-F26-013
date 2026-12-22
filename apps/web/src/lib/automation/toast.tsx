"use client";

import { Check, TriangleAlert, X } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

type Toast = { id: number; tone: "ok" | "danger"; text: string };
const Ctx = createContext<{ ok: (t: string) => void; fail: (t: string) => void } | null>(null);
export const useToast = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("useToast needs <ToastProvider>");
  return c;
};

/** Short confirmations and errors for actions. Announced to screen readers; they clear themselves. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const n = useRef(0);
  const drop = useCallback((id: number) => setItems((l) => l.filter((t) => t.id !== id)), []);
  const push = useCallback((tone: Toast["tone"], text: string) => {
    const id = ++n.current;
    setItems((l) => [...l.slice(-3), { id, tone, text }]);
    setTimeout(() => drop(id), tone === "danger" ? 9000 : 4500);
  }, [drop]);
  const api = useMemo(() => ({ ok: (t: string) => push("ok", t), fail: (t: string) => push("danger", t) }), [push]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div role="status" aria-live="polite" className="no-print pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[min(380px,calc(100vw-32px))] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} className={`glass-strong pointer-events-auto flex items-start gap-3 rounded-[18px] p-3.5 text-[14px] ${t.tone === "danger" ? "text-danger-ink" : ""}`}>
            {t.tone === "danger" ? <TriangleAlert size={18} aria-hidden className="mt-0.5 shrink-0" /> : <Check size={18} aria-hidden className="mt-0.5 shrink-0 text-ok" />}
            <span className="min-w-0 flex-1 break-words">{t.text}</span>
            <button type="button" aria-label="Dismiss" onClick={() => drop(t.id)} className="-m-1 rounded-full p-1 text-muted hover:bg-sunken"><X size={14} /></button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
