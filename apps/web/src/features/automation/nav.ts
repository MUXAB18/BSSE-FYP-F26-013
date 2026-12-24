import {
  Activity, BadgeCheck, BookOpenCheck, Bot, CalendarClock, ChartNoAxesColumn, Cpu, FileClock, Gauge, GitBranch, History, LayoutTemplate, Link2, ListChecks, type LucideIcon, Package, Radio, ServerCog, Settings, Workflow, Zap,
} from "lucide-react";
import type { Permission } from "@/lib/automation/permissions";

/** `tool`: not in the rail's list, but with the tools at its foot (like Settings in the Exora app). `hidden`: reachable (palette, links) but not listed in the rail: the Builder opens from a workflow. */
export interface NavItem { href: string; label: string; icon: LucideIcon; needs?: Permission; soon?: boolean; tool?: boolean; hidden?: boolean }
const ROOT = "/automation";
/** The automation sidebar: grouped by what a person is trying to do, not by table. Monitor is what is happening now; Build is what makes it happen (workflows and when they start). `soon` items have no backend yet and say so on their page. */
export const AUTOMATION_NAV: { title: string; items: NavItem[] }[] = [
  { title: "Monitor", items: [
    { href: ROOT, label: "Overview", icon: Gauge, needs: "workflows.read" },
    { href: `${ROOT}/executions`, label: "Executions", icon: ListChecks, needs: "workflows.read" },
    { href: `${ROOT}/approvals`, label: "Approvals", icon: BadgeCheck, needs: "approvals.decide" },
    { href: `${ROOT}/queue`, label: "Queue & workers", icon: ServerCog, needs: "operations.read" },
    { href: `${ROOT}/analytics`, label: "Analytics", icon: ChartNoAxesColumn, needs: "workflows.read" },
    { href: `${ROOT}/intelligence`, label: "Process intelligence", icon: Activity, needs: "analytics.read" },
  ] },
  { title: "Business", items: [
    { href: `${ROOT}/orders`, label: "Orders", icon: Package, needs: "orders.read" },
  ] },
  { title: "Build", items: [
    { href: `${ROOT}/workflows`, label: "Workflows", icon: Workflow, needs: "workflows.read" },
    { href: `${ROOT}/builder`, label: "Builder", icon: GitBranch, needs: "workflows.read", hidden: true },
    { href: `${ROOT}/templates`, label: "Templates", icon: LayoutTemplate, needs: "workflows.read" },
    { href: `${ROOT}/triggers`, label: "Triggers", icon: Zap, needs: "workflows.read" },
    { href: `${ROOT}/schedules`, label: "Schedules", icon: CalendarClock, needs: "workflows.read" },
    { href: `${ROOT}/events`, label: "Events", icon: Radio, needs: "workflows.read" },
  ] },
  { title: "Intelligence", items: [
    { href: `${ROOT}/agents`, label: "AI agents", icon: Bot, needs: "agents.read" },
    { href: `${ROOT}/agents/runs`, label: "Agent runs", icon: History, needs: "agents.read" },
    { href: `${ROOT}/models`, label: "Models", icon: Cpu, needs: "agents.read" },
    { href: `${ROOT}/rules`, label: "Business rules", icon: BookOpenCheck, soon: true },
  ] },
  { title: "Connect & govern", items: [
    { href: `${ROOT}/integrations`, label: "Integrations", icon: Link2, needs: "automations.manage" },
    { href: `${ROOT}/audit`, label: "Audit logs", icon: FileClock, needs: "audit.read" },
    { href: `${ROOT}/settings`, label: "Settings", icon: Settings, tool: true },
  ] },
];
const HREFS = AUTOMATION_NAV.flatMap((g) => g.items.map((i) => i.href));
const under = (path: string, href: string) => path === href || path.startsWith(`${href}/`);
/** The page's own item is the one that lights up: "Agent runs" (/agents/runs) is not also "AI agents" (/agents). */
export const isActive = (path0: string, href: string) => {
  const path = under(path0, `${ROOT}/builder`) ? `${ROOT}/workflows` : path0;      // the editor belongs to Workflows in the rail
  return href === ROOT ? path === ROOT : under(path, href) && !HREFS.some((h) => h !== href && h.length > href.length && under(path, h));
};
