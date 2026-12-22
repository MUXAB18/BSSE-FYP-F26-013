import type { Metadata } from "next";
import { Suspense } from "react";
import { Deal } from "@/features/deal";

export const metadata: Metadata = { title: "Lead" };

export default function Page({ params }: PageProps<"/leads/[id]">) {
  return <Suspense fallback={<p className="text-muted">Loading lead…</p>}>{params.then(({ id }) => <Deal id={id} />)}</Suspense>;
}
