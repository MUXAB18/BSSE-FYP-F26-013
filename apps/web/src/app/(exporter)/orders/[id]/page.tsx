import type { Metadata } from "next";
import { Suspense } from "react";
import { OrderDetail } from "@/features/order-detail";

export const metadata: Metadata = { title: "Order" };

export default function Page({ params }: PageProps<"/orders/[id]">) {
  return <Suspense fallback={<p className="text-muted">Loading order…</p>}>{params.then(({ id }) => <OrderDetail id={id} />)}</Suspense>;
}
