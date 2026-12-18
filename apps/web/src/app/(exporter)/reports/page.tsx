import type { Metadata } from "next";
import { Reports } from "@/features/reports";

export const metadata: Metadata = { title: "Buyer reports" };

export default function Page() {
  return <Reports />;
}
