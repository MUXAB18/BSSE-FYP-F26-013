import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buildDemoData } from "@/lib/demo/data";
import { buyerView, trackingToken } from "@/lib/domain/delivery";
import { fmtDate, fmtDateTime, num } from "@/lib/format";

export const metadata: Metadata = { title: "Order tracking", robots: { index: false } };
/** Reads the token from the address, so it renders per request (same as the other request-bound pages). */
export const instant = false;

/** What a customer opens from a report link. Built only from the buyer projection. */
export default async function Page({ params }: PageProps<"/track/[token]">) {
  const { token } = await params;
  const data = buildDemoData();
  const order = data.orders.find((o) => trackingToken(o) === token);
  if (!order) notFound();
  const v = buyerView(order, data.reports);
  return (
    <main className="mx-auto max-w-2xl px-5 py-10">
      <p className="mb-1 text-[13px] text-muted">Preview with sample data. A real link shows live progress.</p>
      <h1 className="text-[30px] font-semibold tracking-tight">Order {v.poNo}</h1>
      <p className="text-muted">{v.product}, {num(v.quantity)} pieces. Our reference {v.code}.</p>
      <div className="my-6 rounded-card bg-surface p-5">
        <div className="flex items-end justify-between gap-3"><p className="text-[44px] leading-none font-semibold">{v.percent}%</p><p className="text-right text-muted">{v.promisedShipDate ? <>Expected to ship<br /><strong className="text-fg">{fmtDate(v.promisedShipDate)}</strong></> : "Ship date not yet confirmed"}</p></div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={v.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Production progress"><div className="h-full bg-primary" style={{ width: `${v.percent}%` }} /></div>
      </div>
      <section className="mb-6 rounded-card bg-surface p-5"><h2 className="mb-3 text-[17px] font-semibold">Where it is</h2>
        <ul className="space-y-2">{v.stages.map((s) => <li key={s.name} className="flex justify-between gap-3"><span>{s.name}</span><span className="text-muted">{s.pct}%</span></li>)}</ul></section>
      <section className="rounded-card bg-surface p-5"><h2 className="mb-3 text-[17px] font-semibold">Updates</h2>
        {v.updates.length ? <ul className="space-y-2">{v.updates.map((u) => <li key={u.at + u.text}><span className="block">{u.text}</span><span className="text-[13px] text-muted">{fmtDateTime(u.at)}</span></li>)}</ul> : <p className="text-muted">No updates yet.</p>}</section>
    </main>
  );
}
