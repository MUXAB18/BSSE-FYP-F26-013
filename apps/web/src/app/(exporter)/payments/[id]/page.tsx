import type { Metadata } from "next";
import { Suspense } from "react";
import { Invoice } from "@/features/invoice";

export const metadata: Metadata = { title: "Invoice" };

export default function Page({ params }: PageProps<"/payments/[id]">) {
  return <Suspense fallback={<p className="text-muted">Loading invoice…</p>}>{params.then(({ id }) => <Invoice id={id} />)}</Suspense>;
}
