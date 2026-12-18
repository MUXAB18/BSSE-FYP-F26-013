import type { Metadata } from "next";
import { OrderPlanner } from "@/features/planner";

export const metadata: Metadata = { title: "Order planner" };

export default function Page() {
  return <OrderPlanner />;
}
