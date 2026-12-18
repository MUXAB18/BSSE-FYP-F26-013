"use client";

import { ArrowLeft, Printer } from "lucide-react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { btn, Button, Empty, PageHeader, Panel } from "@/components/ui";
import { num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";

/** A4 sticker sheet. The QR holds only the lot's opaque token (F-ORD-04). */
export function OrderTags({ id }: { id: string }) {
  const { orders } = useApp();
  const o = orders.find((x) => x.id === id);
  if (!o?.lots.length) return <Panel flush><Empty title="No tags to print">This order has no lots. <Link href="/orders" className="font-medium underline decoration-accent decoration-2 underline-offset-4">Back to orders</Link></Empty></Panel>;
  return (
    <>
      <div className="no-print"><PageHeader title={`QR tags, ${o.code}`} sub={`${plural(o.lots.length, "lot")}. Print on A4 sticker paper, or save as PDF from the print window.`}>
        <Link href={`/orders/${o.id}`} className={btn()}><ArrowLeft size={16} aria-hidden />Back to order</Link><Button variant="primary" onClick={() => window.print()}><Printer size={16} aria-hidden />Print tags</Button>
      </PageHeader></div>
      <ul className="grid max-w-[820px] grid-cols-1 gap-3 sm:grid-cols-2 print:max-w-none print:grid-cols-2">
        {o.lots.map((l) => (
          <li key={l.id} className="flex break-inside-avoid items-center gap-4 rounded-field border border-line bg-white p-4 text-black">
            <QRCodeSVG value={l.qrToken} size={104} level="M" title={`QR for lot ${l.lotNo}`} />
            <div className="min-w-0"><p className="text-2xl font-bold">Lot {l.lotNo}</p><p className="font-medium">{o.code}</p><p className="text-[13px]">{num(l.quantity)} pcs</p><p className="line-clamp-2 text-[13px]">{o.description}</p></div>
          </li>))}
      </ul>
    </>
  );
}
