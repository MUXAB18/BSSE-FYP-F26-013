import type { Metadata } from "next";
import { CrmAssistant } from "@/features/crm-assistant";

export const metadata: Metadata = { title: "CRM assistant" };

export default function Page() {
  return <CrmAssistant />;
}
