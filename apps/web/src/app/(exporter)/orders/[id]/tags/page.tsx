import type { Metadata } from "next";
import { Suspense } from "react";
import { OrderTags } from "@/features/order-tags";

export const metadata: Metadata = { title: "QR tags" };

export default function Page({ params }: PageProps<"/orders/[id]/tags">) {
  return <Suspense fallback={<p className="text-muted">Loading order…</p>}>{params.then(({ id }) => <OrderTags id={id} />)}</Suspense>;
}
