import type { Metadata } from "next";
import { Payments } from "@/features/payments";

export const metadata: Metadata = { title: "Payments" };

export default function Page() {
  return <Payments />;
}
