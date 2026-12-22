import { cookies } from "next/headers";
import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { AutomationFrame } from "@/features/automation/frame";
import { ACCESS, REFRESH } from "@/lib/automation/server-session";

export const metadata: Metadata = { title: "Automation" };

/** The cookie check is only a hint, so a visitor with no session sees the sign-in at once. The API decides who is really signed in. */
async function Frame({ children }: { children: ReactNode }) {
  const jar = await cookies();
  return <AutomationFrame knownSignedOut={!jar.has(ACCESS) && !jar.has(REFRESH)}>{children}</AutomationFrame>;
}

export default function AutomationLayout({ children }: { children: ReactNode }) {
  return <Suspense><Frame>{children}</Frame></Suspense>;
}
