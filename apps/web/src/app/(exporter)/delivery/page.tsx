import type { Metadata } from "next";
import { Delivery } from "@/features/delivery";

export const metadata: Metadata = { title: "Delivery" };

export default function Page() {
  return <Delivery />;
}
