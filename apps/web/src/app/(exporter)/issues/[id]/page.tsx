import type { Metadata } from "next";
import { Suspense } from "react";
import { IssueThread } from "@/features/issue-thread";

export const metadata: Metadata = { title: "Issue" };

export default function Page({ params }: PageProps<"/issues/[id]">) {
  return <Suspense fallback={<p className="text-muted">Loading issue…</p>}>{params.then(({ id }) => <IssueThread id={id} />)}</Suspense>;
}
