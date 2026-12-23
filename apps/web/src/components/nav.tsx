import { Calculator, Calendar, ChartNoAxesColumn, ChartPie, Factory, House, Inbox, type LucideIcon, Mail, TrendingUp, TriangleAlert, Building2, Ticket, UsersRound, Wallet, Workflow } from "lucide-react";

/** The rounded checklist square from the reference rail; lucide has no exact match. */
export const OrdersIcon = (({ size = 24, strokeWidth = 1.5, className }: { size?: number | string; strokeWidth?: number | string; className?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={className}><rect x="3.5" y="3.5" width="17" height="17" rx="5" /><path d="m8 9.6 1.3 1.3L11.8 8.4" /><path d="M14 10h2.5" /><path d="M8 15h8" /></svg>
)) as unknown as LucideIcon;

/** A small line-drawn version of the Exora robot (antenna, ear pads, a > eye, a round eye and a smile), for the CRM assistant. */
export const BotIcon = (({ size = 24, strokeWidth = 1.5, className }: { size?: number | string; strokeWidth?: number | string; className?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={className}>
    <path d="M12 5.2V3.6" /><circle cx="12" cy="2.7" r="0.9" />
    <rect x="4.6" y="5.2" width="14.8" height="12" rx="5" />
    <path d="M2.7 10.2v3.2M21.3 10.2v3.2" />
    <path d="m8.1 9.4 2.3 1.5-2.3 1.5" /><circle cx="14.7" cy="10.9" r="0.9" fill="currentColor" stroke="none" />
    <path d="M9.9 14.4q2.1 1.4 4.2 0" />
    <path d="M9 20.4h6" />
  </svg>
)) as unknown as LucideIcon;

export type NavItem = [href: string, label: string, icon: LucideIcon];
export const NAV: { title?: string; items: NavItem[] }[] = [
  { items: [["/dashboard", "Home", House], ["/calendar", "Calendar", Calendar]] },
  { title: "Sales", items: [["/crm", "CRM assistant", BotIcon], ["/leads", "Leads", Ticket], ["/buyers", "Customers", UsersRound], ["/planner", "Order planner", Calculator]] },
  { title: "Work", items: [["/orders", "Orders", OrdersIcon], ["/production", "Production", Factory], ["/vendors", "Vendors", Building2], ["/issues", "Issues", TriangleAlert]] },
  { title: "Follow-up", items: [["/reports", "Reports", ChartPie], ["/delivery", "Delivery", Inbox], ["/automations", "Automations", Workflow], ["/email", "Email", Mail], ["/payments", "Payments", Wallet], ["/insights", "Insights", ChartNoAxesColumn], ["/forecast", "Forecast", TrendingUp]] },
];

