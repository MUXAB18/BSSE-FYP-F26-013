import { AgentDetailPage } from "@/features/automation/agent-detail";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AgentDetailPage id={id} />;
}

export const instant = false;
