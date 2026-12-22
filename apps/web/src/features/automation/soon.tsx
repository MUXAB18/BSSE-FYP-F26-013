import { Bot, BookOpenCheck, Cpu, type LucideIcon } from "lucide-react";
import { PageHeader } from "@/components/ui";

const PAGES: Record<"agents" | "models" | "rules", { title: string; icon: LucideIcon; lead: string; missing: string; today: string }> = {
  agents: { title: "AI agents", icon: Bot, lead: "Agents that read a situation, decide and act inside a workflow.", missing: "There is no agent in the platform yet: no agent records, no agent step type and no endpoint. Showing a list or a button here would be made up.", today: "Today, a person decides at an approval step, and the quality-rejection step applies a fixed rule." },
  models: { title: "Models", icon: Cpu, lead: "Which language models the company allows, and what each costs and may see.", missing: "The model gateway (packages/ai) is planned but not built, so there are no models, keys or usage figures to show.", today: "AI-written reports are designed to keep numbers out of the model's hands; that work comes with the gateway." },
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
