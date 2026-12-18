import type { Metadata } from "next";
import { Leads } from "@/features/leads";

export const metadata: Metadata = { title: "Leads" };

export default function Page() {
  return <Leads />;
}
