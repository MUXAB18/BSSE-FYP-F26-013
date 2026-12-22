"use client";

import { Settings as Cog } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PageHeader, Tabs } from "@/components/ui";
import { Activity } from "./activity";
import { EmailGate } from "./bits";
import { Compose } from "./compose";
import { Rules } from "./rules";
import { Templates } from "./templates";

type Tab = "write" | "activity" | "templates" | "rules";
const TABS: [Tab, string][] = [["write", "Write"], ["activity", "Activity"], ["templates", "Templates"], ["rules", "Automatic emails"]];

/** /email: write an email, see what was sent, keep templates, and set up automatic emails. Connecting an account lives in Settings → Email. */
export function EmailHub() {
  const router = useRouter(), params = useSearchParams();
  const tab = TABS.find(([k]) => k === params.get("tab"))?.[0] ?? "write";
  const go = (t: Tab) => router.replace(t === "write" ? "/email" : `/email?tab=${t}`, { scroll: false });
  return (
    <>
      <PageHeader title="Email" sub="Write, send and automate email from your own account.">
        <Tabs label="Email" value={tab} onChange={go} items={TABS} />
        <Link href="/settings?tab=email" className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-surface px-4 text-sm font-semibold ring-1 ring-line ring-inset hover:bg-solid"><Cog size={15} aria-hidden />Email accounts</Link>
      </PageHeader>
      <EmailGate>
        {tab === "write" && <Compose key={params.get("draft") ?? params.get("customerId") ?? "new"} />}
        {tab === "activity" && <Activity />}
        {tab === "templates" && <Templates />}
        {tab === "rules" && <Rules />}
      </EmailGate>
    </>
  );
}
