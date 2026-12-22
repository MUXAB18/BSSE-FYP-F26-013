import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AutomationFrame } from "@/features/automation/frame";

export const metadata: Metadata = { title: "Automation engine" };

export default function AutomationLayout({ children }: { children: ReactNode }) {
  return <AutomationFrame>{children}</AutomationFrame>;
}
