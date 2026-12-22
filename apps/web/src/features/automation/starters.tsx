"use client";

import { Activity, Bot, FileText, Package, Plug, ShieldCheck, Wallet, Gauge, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { EmptyState, Skeleton } from "@/components/automation/kit";
import { Button } from "@/components/ui";
import { useQuery } from "@/lib/automation/hooks";
import { useToast } from "@/lib/automation/toast";
import type { TemplateRow } from "@/lib/automation/types";
import { UseDialog } from "./templates";
import { useGo } from "./shared";

const ICON: Record<string, LucideIcon> = { approvals: ShieldCheck, orders: Package, quality: Gauge, agents: Bot, payments: Wallet, integrations: Plug, monitoring: Activity };
/** The ones worth showing first on an empty page, in this order. Anything else the platform ships follows. */
const FEATURED = ["builtin:overdue-invoice-escalation", "builtin:order-confirmed-signoff", "builtin:stage-rejection-check", "builtin:watch-web-address", "builtin:route-incoming-by-type", "builtin:manager-approval-gate"];
const SHOWN = 6;

/** What an empty Workflows page offers instead of a blank table: ready-made workflows to copy, or a blank one. Copies are drafts; nothing runs until someone activates them. */
export function Starters({ canWrite, onBlank }: { canWrite: boolean; onBlank: () => void }) {
  const toast = useToast(), go = useGo();
  const tpl = useQuery<{ builtin: TemplateRow[]; items: TemplateRow[] }>("/workflow-templates", { limit: 100 });
  const [pick, setPick] = useState<TemplateRow | null>(null);
  if (!canWrite) return <EmptyState title="No workflows yet">Ask a manager to create one.</EmptyState>;
  const all = tpl.data?.builtin ?? [];
  const rank = (t: TemplateRow) => { const i = FEATURED.indexOf(t.id); return i < 0 ? FEATURED.length : i; };
  const shown = [...all].sort((a, b) => rank(a) - rank(b)).slice(0, SHOWN);
  return (
    <div className="px-4 pb-6 pt-8 sm:px-8">
      <div className="mx-auto max-w-[560px] text-center">
        <h2 className="text-[18px] font-semibold">Start with a ready-made workflow</h2>
        <p className="mt-1 text-[14px] text-muted">Pick one to copy. It opens as a draft you can change, and nothing runs until you activate it.</p>
      </div>
      <ul className="mx-auto mt-6 grid max-w-[1040px] gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Ready-made workflows">
        {tpl.loading && !tpl.data ? Array.from({ length: 3 }, (_, i) => <li key={i}><Skeleton className="h-[148px] w-full rounded-xl" /></li>) : shown.map((t) => {
          const Icon = ICON[t.category] ?? FileText;
          return (
            <li key={t.id} className="flex flex-col rounded-xl bg-solid p-4 ring-1 ring-line">
              <div className="flex items-center gap-2.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-sunken" aria-hidden><Icon size={17} /></span>
                <h3 className="min-w-0 text-[14px] leading-snug font-semibold">{t.name}</h3>
              </div>
              <p className="mt-2 line-clamp-3 flex-1 text-[13px] text-muted" title={t.description ?? undefined}>{t.description}</p>
              <div className="mt-3"><Button variant="ghost" className="bg-sunken hover:bg-primary hover:text-on-primary" onClick={() => setPick(t)}>Use this workflow</Button></div>
            </li>
          );
        })}
      </ul>
      <p className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[13px] text-muted">
        <button type="button" onClick={onBlank} className="font-medium text-fg underline-offset-2 hover:underline">Start from a blank workflow</button>
        {all.length > SHOWN && <Link href="/automation/templates" className="font-medium text-fg underline-offset-2 hover:underline">See all {all.length} templates</Link>}
      </p>
      {pick && <UseDialog t={pick} onClose={() => setPick(null)} onDone={(id) => { setPick(null); toast.ok("Workflow created as a draft"); go(`/automation/builder?workflow=${id}`); }} />}
    </div>
  );
}
