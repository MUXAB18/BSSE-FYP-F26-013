import { AgentRunPage } from "@/features/automation/agent-runs";

export default async function Page({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  return <AgentRunPage id={runId} />;
}

export const instant = false;
