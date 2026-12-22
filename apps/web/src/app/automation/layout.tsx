import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AutomationFrame } from "@/features/automation/frame";

export const metadata: Metadata = { title: "Automation" };

/** The automation console: its own app (own top bar and sidebar, not the Exora shell), signed in with Clerk. Only administrators can change automations. */
export default function AutomationLayout({ children }: { children: ReactNode }) {
  return <AutomationFrame>{children}</AutomationFrame>;
}
