"use client";

import type { EmailMessageDetailDto, EmailMessageDto, EmailStatus } from "@exora/shared";
import { LoaderCircle, Paperclip, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Empty, Modal, Panel, Pill } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { recipientsText, sizeText, statusInfo, timeAgo, whenText } from "@/lib/email/plain";
import { useQuery, useDebounced } from "@/lib/automation/hooks";
import { useLiveReload, useLiveStatus } from "@/lib/email/live";
import { problemText } from "@/lib/email/use";
import { IssueNote, Problem, Success } from "./bits";

type Page = { items: EmailMessageDto[]; nextCursor: string | null };
const FILTERS: [string, string, EmailStatus | ""][] = [["all", "Everything", ""], ["draft", "Drafts", "draft"], ["queued", "Waiting", "queued"], ["accepted", "Sent", "accepted"], ["failed", "Didn't send", "failed"]];

/** Everything you wrote, sent or saved, newest first. "Sent" here means the provider accepted it. */
export function Activity() {
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const search = useDebounced(q.trim(), 300);
  const status = FILTERS.find((f) => f[0] === filter)![2];
  const query = { limit: 25, status: status || undefined, q: search || undefined };
  const key = JSON.stringify(query);
  // The first page follows along (every few seconds, only while the page is showing), so "Waiting to send" turns into "Accepted" by itself.
  const liveOn = useLiveStatus();
  const first = useQuery<Page>("/email/messages", query, { poll: liveOn ? 60_000 : 5000 });
  useLiveReload(first.reload, ["message"]);
  const [extra, setExtra] = useState<{ key: string; items: EmailMessageDto[]; next: string | null } | null>(null);
  const [more, setMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const added = extra && extra.key === key ? extra : null;
  const items = [...(first.data?.items ?? []), ...(added?.items ?? [])];
  const next = added ? added.next : (first.data?.nextCursor ?? null);
  const loading = first.loading && !first.data;
  const error = moreError ?? (first.error ? problemText(first.error) : null);
  const reload = first.reload;

  async function loadMore() {
    if (!next) return;
    setMore(true); setMoreError(null);
    try { const p = await api.get<Page>("/email/messages", { ...query, cursor: next }); setExtra({ key, items: [...(added?.items ?? []), ...p.items], next: p.nextCursor }); }
    catch (e) { setMoreError(problemText(e)); } finally { setMore(false); }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">{FILTERS.map(([k, label]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className={`min-h-[42px] rounded-full px-4 text-sm font-semibold transition-colors ${filter === k ? "bg-primary text-on-primary" : "bg-surface hover:bg-sunken"}`}>{label}</button>)}</div>
        <label className="relative ml-auto min-w-[220px] flex-1 sm:max-w-xs"><span className="sr-only">Search your emails</span><Search size={16} aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by subject or address" className="field pl-10" /></label>
      </div>
      {error && <Problem>{error}</Problem>}
      <Panel flush>
        {loading && !items.length ? <p className="px-5 py-10 text-center text-muted" aria-busy>Loading…</p>
          : !items.length ? <Empty title={search || status ? "Nothing matches" : "No emails yet"}>{search || status ? "Try a different filter or search." : <>Emails you write or that your automatic rules send will appear here. <Link href="/email?tab=write" className="font-semibold text-fg underline">Write your first email</Link>.</>}</Empty>
          : (
            <ul>{items.map((m) => {
              const s = statusInfo(m);
              return (
                <li key={m.id} className="border-t border-line first:border-t-0">
                  <button type="button" onClick={() => setOpen(m.id)} className="flex w-full min-h-[64px] flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-left hover:bg-sunken/60">
                    <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{m.subject || "(No subject yet)"}</span><span className="block truncate text-[13px] text-muted">{recipientsText(m.to, m.cc.length)}{m.attachments.length > 0 && <Paperclip size={12} aria-label="Has attachments" className="ml-2 inline" />}{m.source === "automation" && " · Automatic"}{m.source === "test" && " · Test"}</span></span>
                    <Pill tone={s.tone}>{s.label}</Pill>
                    <span className="w-28 text-right text-[12px] text-muted max-sm:w-auto">{timeAgo(m.acceptedAt ?? m.createdAt)}</span>
                  </button>
                </li>
              );
            })}</ul>
          )}
      </Panel>
      {next && <div className="text-center"><Button disabled={more} onClick={() => void loadMore()}>{more ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : null}Show more</Button></div>}
      {open && <Detail id={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </div>
  );
}

function Detail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const router = useRouter();
  const [m, setM] = useState<EmailMessageDetailDto | null>(null);
  const [err, setErr] = useState<string | null>(null), [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false);
  useEffect(() => { let live = true; api.get<EmailMessageDetailDto>(`/email/messages/${id}`).then((x) => { if (live) setM(x); }).catch((e) => { if (live) setErr(problemText(e)); }); return () => { live = false; }; }, [id]);
  const act = async (fn: () => Promise<EmailMessageDetailDto | void>, done: string) => {
    setBusy(true); setErr(null); setOk(null);
    try { const r = await fn(); if (r) setM(r); setOk(done); onChanged(); }
    catch (e) { if (e instanceof ApiError && e.problems.includes("confirm_needed")) setConfirm(true); else setErr(problemText(e)); }
    finally { setBusy(false); }
  };
  if (!m) return <Modal title="Email" onClose={onClose}>{err ? <Problem>{err}</Problem> : <p className="text-muted" aria-busy>Loading…</p>}</Modal>;
  const s = statusInfo(m);
  return (
    <Modal title={m.subject || "Draft"} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2"><Pill tone={s.tone}>{s.label}</Pill>{m.source === "automation" && <Pill tone="muted">Sent by a rule</Pill>}{m.source === "test" && <Pill tone="muted">Test email</Pill>}</div>
        <p className="text-[14px] text-muted">{s.note}</p>
        {m.issue && <IssueNote issue={m.issue} busy={busy} onAction={m.status === "failed" && m.issue.action === "retry" ? () => void act(() => api.post(`/email/messages/${m.id}/retry`, {}), "We will try again now.") : m.issue.action === "connect" || m.issue.action === "reconnect" ? () => router.push("/settings?tab=email") : undefined} />}
        {m.detail && <p className="text-[12px] text-muted">For administrators: {m.detail}{m.errorCode ? ` (${m.errorCode})` : ""}</p>}
        <dl className="grid gap-x-6 gap-y-2 text-[14px] sm:grid-cols-[110px_1fr]">
          <dt className="text-muted">From</dt><dd className="min-w-0 break-words">{m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress}</dd>
          <dt className="text-muted">To</dt><dd className="min-w-0 break-words">{m.to.join(", ") || "Nobody yet"}</dd>
          {m.cc.length > 0 && <><dt className="text-muted">Cc</dt><dd className="min-w-0 break-words">{m.cc.join(", ")}</dd></>}
          {m.bcc.length > 0 && <><dt className="text-muted">Bcc</dt><dd className="min-w-0 break-words">{m.bcc.join(", ")}</dd></>}
          <dt className="text-muted">Written</dt><dd>{whenText(m.createdAt)}</dd>
          {m.scheduledAt && m.status === "queued" && <><dt className="text-muted">Will be sent</dt><dd>{whenText(m.scheduledAt)}</dd></>}
          {m.acceptedAt && <><dt className="text-muted">Accepted</dt><dd>{whenText(m.acceptedAt)}</dd></>}
        </dl>
        {m.attachments.length > 0 && <p className="flex flex-wrap items-center gap-2 text-[13px]"><Paperclip size={14} aria-hidden />{m.attachments.map((a) => `${a.filename} (${sizeText(a.size)})`).join(", ")}</p>}
        <pre className="max-h-72 overflow-auto rounded-[16px] bg-sunken p-4 font-sans text-[14px] leading-relaxed whitespace-pre-wrap">{m.bodyText || "(No message yet)"}</pre>
        {err && <Problem>{err}</Problem>}{ok && <Success>{ok}</Success>}
        <div className="flex flex-wrap justify-end gap-2">
          {m.status === "draft" && <><Button variant="danger" disabled={busy} onClick={() => void act(async () => { await api.del(`/email/drafts/${m.id}`); onClose(); }, "Draft deleted.")}>Delete draft</Button><Link href={`/email?tab=write&draft=${m.id}`} className="inline-flex min-h-[42px] items-center rounded-full bg-primary px-5 text-sm font-semibold text-on-primary hover:bg-primary-hover">Continue editing</Link></>}
          {m.status === "queued" && <Button disabled={busy} onClick={() => void act(() => api.post(`/email/messages/${m.id}/cancel`, {}), "Cancelled. It will not be sent.")}>Cancel sending</Button>}
          {m.status === "failed" && !m.issue && <Button variant="primary" disabled={busy} onClick={() => void act(() => api.post(`/email/messages/${m.id}/retry`, {}), "We will try again now.")}>Try again</Button>}
          <Button onClick={onClose}>Close</Button>
        </div>
      </div>
      {confirm && (
        <Modal title="Send it again?" onClose={() => setConfirm(false)}>
          <p className="text-[14px] text-muted">We can&apos;t be sure this email was not already sent. Please look in your Sent folder first. If it isn&apos;t there, send it again.</p>
          <div className="mt-5 flex justify-end gap-2"><Button onClick={() => setConfirm(false)}>Not yet</Button><Button variant="primary" disabled={busy} onClick={() => { setConfirm(false); void act(() => api.post(`/email/messages/${m.id}/retry`, { confirm: true }), "We will send it again now."); }}>Send it again</Button></div>
        </Modal>
      )}
    </Modal>
  );
}
