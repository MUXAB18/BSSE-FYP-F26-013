"use client";

import { Check, CircleX, Clock, Copy, ExternalLink, RotateCw, Send } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, Empty, PageHeader, Panel, Pill, Tabs, Tile } from "@/components/ui";
import { addressFor, channelLabel, CHANNELS, manualLinks, trackingUrl, trackingToken } from "@/lib/domain/delivery";
import { isActive } from "@/lib/domain/orders";
import { fmtDateTime, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Channel, Delivery as D, DeliveryStatus } from "@/lib/types";

type Tab = "outbox" | "channels" | "links";
const STATUS: Record<DeliveryStatus, { tone: "ok" | "warn" | "danger" | "info"; label: string; icon: typeof Check }> = {
  queued: { tone: "info", label: "Queued", icon: Clock }, sent: { tone: "warn", label: "Sent", icon: Send },
  delivered: { tone: "ok", label: "Delivered", icon: Check }, failed: { tone: "danger", label: "Failed", icon: CircleX },
};

export function Delivery() {
  const { delivery, buyers, orders, reports, buyerName, dispatch, links } = useApp();
  const mail = links.accounts.find((a) => (a.provider === "gmail" || a.provider === "email_smtp") && a.status === "connected");
  const [tab, setTab] = useState<Tab>("outbox");
  const [filter, setFilter] = useState<DeliveryStatus | "all">("all");
  const [open, setOpen] = useState<string | null>(null);
  const items = delivery.items;
  const count = (s: DeliveryStatus) => items.filter((d) => d.status === s).length;
  const shown = items.filter((d) => filter === "all" || d.status === filter);
  const rate = items.length ? Math.round((count("delivered") / items.length) * 100) : 0;
  const report = (d: D) => reports.find((r) => r.id === d.reportId);
  return (
    <>
      <PageHeader title="Delivery" sub="Approved reports go out on each customer's channels, and failures are retried or fall back to email. This demo uses a fake provider: nothing leaves your computer.">
        <Tabs label="Section" value={tab} onChange={setTab} items={[["outbox", "Outbox"], ["channels", "Channels"], ["links", "Tracking links"]]} />
      </PageHeader>
      {mail ? (
        <p className="mb-5 flex items-start gap-2 rounded-card bg-ok-soft px-4 py-3 text-[14px] text-ok-ink"><Check size={16} className="mt-0.5 shrink-0" aria-hidden /><span><b>Emails go out by themselves</b> from {mail.detail}. Approve a report and the client gets it with their tracking link.</span></p>
      ) : (
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-card bg-warn-soft px-4 py-3 text-[14px] text-warn-ink"><span className="min-w-0 flex-1"><b>Connect Gmail to send reports automatically.</b> Until then you can send any message yourself with the buttons in the outbox.</span><Link href="/connections" className="rounded-full bg-primary px-4 py-2 font-medium text-on-primary">Connect Gmail</Link></div>
      )}
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Tile cls="bg-lime text-on-accent" label="Delivered" value={`${rate}%`} note={`${count("delivered")} of ${items.length} messages`} />
        <Tile cls="bg-sky text-on-accent" label="On the way" value={count("queued") + count("sent")} note="queued or sent, not yet confirmed" />
        <Tile cls="bg-peach text-on-accent" label="Failed" value={count("failed")} note="retry them or fix the address" />
        <Tile cls="bg-primary text-on-primary" label="Waiting for approval" value={reports.filter((r) => r.status === "pending_approval").length} note="reports not sent yet" />
      </div>
      {tab === "outbox" && (
        <Panel title="Outbox" sub="Newest first" action={<Tabs inset label="Status" value={filter} onChange={setFilter} items={[["all", "All"], ["failed", "Failed"], ["queued", "Queued"], ["delivered", "Delivered"]]} />}>
          {shown.length ? <ul className="divide-y divide-line">{shown.map((d) => {
            const st = STATUS[d.status], r = report(d);
            return (
              <li key={d.id} className="py-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Pill tone={st.tone} icon={st.icon}>{st.label}</Pill>
                  <span className="font-medium">{channelLabel(d.channel)}</span>
                  <span className="min-w-0 flex-1 text-muted">{d.to || "No address"}, {buyerName(d.buyerId)}</span>
                  <span className="text-[13px] text-muted">{fmtDateTime(d.at)}</span>
                  {d.status === "failed" && d.to && <Button onClick={() => dispatch({ type: "deliveryRetry", id: d.id })}><RotateCw size={15} aria-hidden />Retry</Button>}
                  {d.text && manualLinks(d.channel, d.to, d.text).map((l) => <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-[14px] font-medium hover:bg-sunken"><ExternalLink size={14} aria-hidden />{l.label}</a>)}
                  {d.text && <Button variant="ghost" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>{open === d.id ? "Hide" : "Read"}</Button>}
                </div>
                <p className="text-[13px] text-muted">{r?.trigger}{d.fallbackFor ? `, sent by email because ${channelLabel(d.fallbackFor)} failed` : ""}{d.attempts > 1 ? `, ${plural(d.attempts, "attempt")}` : ""}</p>
                {d.error && <p className="text-[13px] text-danger-ink">{d.error}</p>}
                {open === d.id && <pre className="mt-2 rounded-field bg-sunken px-3.5 py-3 font-sans text-[14px] whitespace-pre-wrap">{d.text}</pre>}
              </li>);
          })}</ul> : <Empty title="Nothing here">Approve a report and its messages appear in the outbox.</Empty>}
        </Panel>
      )}
      {tab === "channels" && (
        <Panel title="Channels per customer" sub="Choose where each customer's reports go. A channel with nothing on file will fail and fall back to email.">
          <ul className="divide-y divide-line">{buyers.map((b) => {
            const on = delivery.prefs[b.id] ?? [];
            const toggle = (c: Channel) => dispatch({ type: "setChannels", buyerId: b.id, channels: on.includes(c) ? on.filter((x) => x !== c) : [...on, c] });
            return (
              <li key={b.id} className="py-4">
                <p className="font-medium"><Link href={`/buyers?id=${b.id}`} className="hover:underline">{b.name}</Link> <span className="text-[13px] font-normal text-muted">{{ auto_send: "sends automatically", approve_first: "you approve first", digest_only: "digest only" }[b.reportMode]}</span></p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{CHANNELS.map((c) => {
                  const addr = addressFor(c.id, b);
                  return (
                    <label key={c.id} className="flex cursor-pointer items-start gap-2.5 rounded-field bg-sunken px-3 py-2.5">
                      <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={on.includes(c.id)} onChange={() => toggle(c.id)} />
                      <span className="min-w-0"><span className="block font-medium">{c.label}</span><span className={`block truncate text-[13px] ${addr ? "text-muted" : "text-danger-ink"}`}>{addr || "Nothing on file"}</span></span>
                    </label>);
                })}</div>
              </li>);
          })}</ul>
        </Panel>
      )}
      {tab === "links" && (
        <Panel title="Tracking links" sub="One read-only page per order. It shows progress and the promised date, and never vendor names, workers or prices.">
          <ul className="divide-y divide-line">{orders.filter((o) => isActive(o) || o.status === "shipped").map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <span className="min-w-0 flex-1"><span className="block font-medium">{o.code}, {buyerName(o.buyerId)}</span><span className="block truncate text-[13px] text-muted">{trackingUrl(o)}</span></span>
              <Button onClick={() => navigator.clipboard?.writeText(trackingUrl(o))}><Copy size={15} aria-hidden />Copy</Button>
              <Link href={`/track/${trackingToken(o)}`} target="_blank" className="inline-flex min-h-10 items-center gap-2 rounded-full bg-sunken px-4 font-semibold"><ExternalLink size={15} aria-hidden />Preview</Link>
            </li>))}</ul>
        </Panel>
      )}
    </>
  );
}
