import type { Metadata } from "next";
import { Buyers } from "@/features/buyers";

export const metadata: Metadata = { title: "Customers" };

export default function Page() {
  return <Buyers />;
}
