import type { Metadata } from "next";
import { NewOrder } from "@/features/order-new";

export const metadata: Metadata = { title: "New order" };

export default function Page() {
  return <NewOrder />;
}
