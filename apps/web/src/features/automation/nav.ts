import {
  BadgeCheck, BookOpenCheck, Bot, CalendarClock, ChartNoAxesColumn, Cpu, FileClock, Gauge, GitBranch, LayoutTemplate, Link2, ListChecks, type LucideIcon, Radio, ServerCog, Settings, Workflow, Zap,
} from "lucide-react";
import type { Permission } from "@/lib/automation/permissions";

export interface NavItem { href: string; label: string; icon: LucideIcon; needs?: Permission; soon?: boolean }
const ROOT = "/automationengine";
/** The automation sidebar: grouped by what a person is trying to do, not by table. `soon` items have no backend yet and say so on their page. */
export const AUTOMATION_NAV: { title: string; items: NavItem[] }[] = [
  { title: "Monitor", items: [
    { href: ROOT, label: "Overview", icon: Gauge, needs: "workflows.read" },
    { href: `${ROOT}/executions`, label: "Executions", icon: ListChecks, needs: "workflows.read" },
    { href: `${ROOT}/approvals`, label: "Approvals", icon: BadgeCheck, needs: "approvals.decide" },
    { href: `${ROOT}/analytics`, label: "Analytics", icon: ChartNoAxesColumn, needs: "workflows.read" },
  ] },
  { title: "Build", items: [
    { href: `${ROOT}/workflows`, label: "Workflows", icon: Workflow, needs: "workflows.read" },
    { href: `${ROOT}/builder`, label: "Builder", icon: GitBranch, needs: "workflows.read" },
    { href: `${ROOT}/templates`, label: "Templates", icon: LayoutTemplate, needs: "workflows.read" },
  ] },
  { title: "Run", items: [
    { href: `${ROOT}/triggers`, label: "Triggers", icon: Zap, needs: "workflows.read" },
    { href: `${ROOT}/schedules`, label: "Schedules", icon: CalendarClock, needs: "workflows.read" },
    { href: `${ROOT}/events`, label: "Events", icon: Radio, needs: "workflows.read" },
    { href: `${ROOT}/queue`, label: "Queue & workers", icon: ServerCog, needs: "operations.read" },
  ] },
  { title: "Intelligence", items: [
    { href: `${ROOT}/agents`, label: "AI agents", icon: Bot, soon: true },
    { href: `${ROOT}/models`, label: "Models", icon: Cpu, soon: true },
    { href: `${ROOT}/rules`, label: "Business rules", icon: BookOpenCheck, soon: true },
  ] },
  { title: "Connect & govern", items: [
    { href: `${ROOT}/integrations`, label: "Integrations", icon: Link2, needs: "automations.manage" },
    { href: `${ROOT}/audit`, label: "Audit logs", icon: FileClock, needs: "audit.read" },
    { href: `${ROOT}/settings`, label: "Settings", icon: Settings },
  ] },
];
export const isActive = (path: string, href: string) => (href === ROOT ? path === ROOT : path === href || path.startsWith(`${href}/`));
