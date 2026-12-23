"use client";

import { Check, CircleX, Clock } from "lucide-react";
import Link from "next/link";
import { Pill } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Report } from "@/lib/types";

export const KIND = { stage: "Progress report", delay: "Delay notice", payment_reminder: "Payment reminder" };

export function ReportPill({ status }: { status: Report["status"] }) {
  return status === "sent" ? <Pill tone="ok" icon={Check}>Sent</Pill> : status === "rejected" ? <Pill tone="danger" icon={CircleX}>Rejected</Pill> : <Pill tone="warn" icon={Clock}>To approve</Pill>;
}

export function ReportRow({ r, href, onClick, active }: { r: Report; href?: string; onClick?: () => void; active?: boolean }) {
  const { buyerName, orders } = useApp();
  const body = (<><span className="flex items-center justify-between gap-2"><span className="font-medium">{KIND[r.kind]}</span><ReportPill status={r.status} /></span>
    <span className="block">{buyerName(r.buyerId)}, {orders.find((o) => o.id === r.orderId)?.code}</span><span className="block text-[13px] text-muted">{r.trigger}, {fmtDateTime(r.createdAt)}</span></>);
  const cls = `block w-full px-5 py-3 text-left transition-colors ${active ? "bg-primary-soft" : "hover:bg-sunken"}`;
  return <li className="border-t border-line">{href ? <Link href={href} className={cls}>{body}</Link> : <button type="button" aria-pressed={active} onClick={onClick} className={cls}>{body}</button>}</li>;
}
