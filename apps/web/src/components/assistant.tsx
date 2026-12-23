"use client";

import { ArrowRight, ArrowUp, Check, Copy, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { org, TODAY } from "@/lib/demo/catalog";
import { answer, STARTERS, type Reply } from "@/lib/domain/assistant";
import { useAssistantPref } from "@/lib/settings";
import { useApp } from "@/lib/store";
import { BotAvatar } from "./exora-bot";

interface Msg { id: number; from: "you" | "bot"; text: string; reply?: Reply }
const HELLO: Reply = { text: "Hi, I am Exora AI. I can tell you what needs attention, find late orders and overdue payments, and draft messages for your customers.", follow: STARTERS };

/** A message for a customer. It can be edited here before it is copied; nothing is ever sent from this window. */
function DraftCard({ to, text }: { to: string; text: string }) {
  const [body, setBody] = useState(text);
  const [done, setDone] = useState<"copied" | "manual" | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(body); setDone("copied"); } catch { box.current?.select(); setDone("manual"); }
    setTimeout(() => setDone(null), 2200);
  };
  return (
    <div className="mt-2.5 overflow-hidden rounded-[18px] bg-solid ring-1 ring-line">
      <p className="px-3.5 pt-3 text-[12px] font-semibold tracking-wide text-muted uppercase">Draft for {to}</p>
      <label className="block"><span className="sr-only">Draft message, you can edit it</span>
        <textarea ref={box} value={body} onChange={(e) => setBody(e.target.value)} rows={9} className="block w-full resize-y bg-transparent px-3.5 py-2 text-[14px] leading-relaxed outline-none" />
      </label>
      <div className="flex items-center justify-between gap-2 border-t border-line px-2.5 py-2">
        <span role="status" className="px-1.5 text-[12px] text-muted">{done === "copied" ? "Copied" : done === "manual" ? "Press Ctrl C to copy" : "Edit it if you like"}</span>
        <button type="button" onClick={() => void copy()} className="flex min-h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-[13px] font-semibold text-on-primary">{done === "copied" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}{done === "copied" ? "Copied" : "Copy"}</button>
      </div>
    </div>
  );
}

function Bubble({ m, last, send, onGo }: { m: Msg; last: boolean; send: (q: string) => void; onGo: () => void }) {
  if (m.from === "you") return <li className="flex justify-end"><p className="max-w-[85%] rounded-[20px] rounded-br-[6px] bg-primary px-4 py-2.5 text-on-primary [overflow-wrap:anywhere]">{m.text}</p></li>;
  const r = m.reply;
  return (
    <li className="flex gap-2.5">
      <BotAvatar size={34} className="mt-0.5" />
      <div className="min-w-0 max-w-[88%]">
        <div className="rounded-[20px] rounded-tl-[6px] bg-sunken px-4 py-2.5">
          <p className="whitespace-pre-line [overflow-wrap:anywhere]">{m.text}</p>
          {r?.lines && <ul className="mt-2.5 space-y-1.5">{r.lines.map((l, i) => (
            <li key={i}>{l.href ? (
              <Link href={l.href} onClick={onGo} className="group flex items-center gap-2 rounded-[14px] bg-solid px-3 py-2 ring-1 ring-line transition-colors hover:bg-primary-soft"><span className="min-w-0 flex-1"><span className="block font-semibold [overflow-wrap:anywhere]">{l.text}</span>{l.sub && <span className="block truncate text-[12px] text-muted">{l.sub}</span>}</span><ArrowRight size={15} aria-hidden className="shrink-0 text-muted transition-transform group-hover:translate-x-0.5" /></Link>
            ) : <span className="block rounded-[14px] bg-solid px-3 py-2 ring-1 ring-line">{l.text}</span>}</li>
          ))}</ul>}
          {r?.draft && <DraftCard to={r.draft.to} text={r.draft.text} />}
        </div>
        {last && r?.follow && <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Suggested questions">{r.follow.map((f) => <li key={f}><button type="button" onClick={() => send(f)} className="min-h-8 rounded-full bg-surface px-3 text-[13px] font-semibold ring-1 ring-line transition-colors hover:bg-primary-soft">{f}</button></li>)}</ul>}
      </div>
    </li>
  );
}

/** The round button in the bottom right corner and the chat window it opens. */
export function Assistant() {
  const app = useApp();
  const [pref] = useAssistantPref();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([{ id: 0, from: "bot", text: HELLO.text, reply: HELLO }]);
  const [text, setText] = useState("");
  const [typing, setTyping] = useState(false);
  const input = useRef<HTMLInputElement>(null), button = useRef<HTMLButtonElement>(null), end = useRef<HTMLDivElement>(null);
  const next = useRef(1), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs, typing, open]);
  if (!pref.on) return null;

  const close = () => { setOpen(false); button.current?.focus(); };
  const send = (q: string) => {
    const t = q.trim().slice(0, 300);
    if (!t || typing) return;
    setMsgs((m) => [...m, { id: next.current++, from: "you", text: t }]);
    setText(""); setTyping(true);
    timer.current = setTimeout(() => {
      const reply = answer(t, { orders: app.orders, buyers: app.buyers, leads: app.leads, issues: app.issues, reports: app.reports, promises: app.promises, today: TODAY, orgName: org.name });
      setMsgs((m) => [...m, { id: next.current++, from: "bot", text: reply.text, reply }]);
      setTyping(false);
    }, 380);
  };
  const again = () => { clearTimeout(timer.current); setTyping(false); setMsgs([{ id: next.current++, from: "bot", text: HELLO.text, reply: HELLO }]); input.current?.focus(); };

  return (
    <div className="no-print">
      {!open && (
        <button ref={button} type="button" aria-haspopup="dialog" aria-label="Open Exora AI, the chat assistant" onClick={() => setOpen(true)}
          className={`group fixed right-4 z-30 flex h-14 items-center gap-2.5 rounded-full bg-primary pr-5 pl-2 text-on-primary shadow-[0_16px_36px_-12px_rgb(14_16_22/0.7)] transition-[transform,bottom] hover:-translate-y-0.5 max-sm:w-14 max-sm:justify-center max-sm:px-0 ${app.live ? "bottom-20 xl:bottom-4" : "bottom-4"}`}>
          <span className="relative"><BotAvatar size={42} thinking /><span aria-hidden className="absolute right-0 bottom-0 h-3 w-3 rounded-full bg-ok ring-2 ring-[var(--primary)]" /></span>
          <span className="font-semibold max-sm:hidden">Exora AI</span>
        </button>
      )}
      {open && (
        <section role="dialog" aria-label="Exora AI" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}
          className="pop-in glass-strong fixed z-40 flex flex-col overflow-hidden rounded-[28px] shadow-float max-sm:inset-x-2 max-sm:bottom-2 max-sm:h-[min(84dvh,660px)] sm:right-4 sm:bottom-4 sm:h-[min(660px,calc(100dvh-32px))] sm:w-[408px]">
          <header className="flex items-center gap-3 border-b border-line px-4 py-3.5">
            <BotAvatar size={46} />
            <div className="min-w-0 flex-1"><h2 className="font-semibold tracking-tight">Exora AI</h2><p className="flex items-center gap-1.5 text-[12px] text-muted"><span aria-hidden className="h-2 w-2 rounded-full bg-ok" />Answers from your live data</p></div>
            <button type="button" aria-label="Start a new chat" onClick={again} className="grid h-10 w-10 place-items-center rounded-full transition-colors hover:bg-sunken"><RotateCcw size={17} aria-hidden /></button>
            <button type="button" aria-label="Close Exora AI" onClick={close} className="grid h-10 w-10 place-items-center rounded-full transition-colors hover:bg-sunken"><X size={19} aria-hidden /></button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" role="log" aria-live="polite" aria-label="Conversation">
            <ul className="space-y-3.5">{msgs.map((m) => <Bubble key={m.id} m={m} last={m.id === msgs[msgs.length - 1].id} send={send} onGo={() => { if (window.matchMedia("(max-width: 639px)").matches) close(); }} />)}
              {typing && <li className="flex gap-2.5" aria-label="Exora AI is thinking"><BotAvatar size={34} thinking className="mt-0.5" /><span className="flex items-center gap-1 rounded-[20px] rounded-tl-[6px] bg-sunken px-4 py-3.5">{[0, 150, 300].map((d) => <span key={d} aria-hidden className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted" style={{ animationDelay: `${d}ms` }} />)}</span></li>}
            </ul>
            <div ref={end} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); send(text); }} className="border-t border-line p-3">
            <div className="flex items-center gap-2 rounded-full bg-sunken p-1.5 pl-4 focus-within:ring-2 focus-within:ring-primary">
              <label className="min-w-0 flex-1"><span className="sr-only">Ask a question</span>
                <input ref={input} value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Ask about orders, payments, leads…" autoComplete="off" className="h-9 w-full bg-transparent outline-none placeholder:text-muted" /></label>
              <button type="submit" aria-label="Send" disabled={!text.trim() || typing} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary text-on-primary transition-opacity disabled:opacity-35"><ArrowUp size={18} aria-hidden /></button>
            </div>
            <p className="mt-2 text-center text-[11px] text-muted">Drafts are never sent for you. Check them before you copy.</p>
          </form>
        </section>
      )}
    </div>
  );
}
