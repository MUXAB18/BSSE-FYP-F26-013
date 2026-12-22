import { BookOpenCheck, type LucideIcon } from "lucide-react";
import { PageHeader } from "@/components/ui";

const PAGES: Record<"rules", { title: string; icon: LucideIcon; lead: string; missing: string; today: string }> = {
  rules: { title: "Business rules", icon: BookOpenCheck, lead: "Company rules that decide things like when an order counts as at risk.", missing: "Rules are not stored as data yet. The delivery-promise logic lives in code, so there is nothing to list or edit.", today: "Workflows can already branch on values and ask for approval; a rule editor is a later step." },
};
/** Pages for parts of the product that do not exist yet. They say so plainly and offer no controls. */
export function SoonPage({ page }: { page: keyof typeof PAGES }) {
  const p = PAGES[page], Icon = p.icon;
  return (
    <>
      <PageHeader title={p.title} sub="Not available yet" />
      <div className="rounded-card bg-surface p-8">
        <Icon size={26} aria-hidden className="text-muted" strokeWidth={1.5} />
        <h2 className="mt-3 text-lg font-semibold">{p.lead}</h2>
        <p className="mt-2 max-w-xl text-[14px]">{p.missing}</p>
        <p className="mt-2 max-w-xl text-[14px] text-muted">{p.today}</p>
      </div>
    </>
  );
}
