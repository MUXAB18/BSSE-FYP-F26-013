import type { EmailMessageDetailDto, EmailMessageDto } from "@exora/shared";
import { api } from "@/lib/automation/api";
import { sleepOrChange } from "./live";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const isFinal = (m: Pick<EmailMessageDto, "status">) => m.status === "accepted" || m.status === "failed" || m.status === "cancelled";

/**
 * Follows one message until the provider has taken it or given up, calling `onUpdate` each time we look. It stops when `signal.stopped` is set
 * (the person left the screen) or after about a minute; a message scheduled for later is not waited for: the first look is enough.
 */
export async function watchMessage(id: string, onUpdate: (m: EmailMessageDetailDto) => void, signal: { stopped: boolean }): Promise<EmailMessageDetailDto | null> {
  let last: EmailMessageDetailDto | null = null;
  for (let i = 0; i < 30 && !signal.stopped; i++) {
    try { last = await api.get<EmailMessageDetailDto>(`/email/messages/${id}`); } catch { await sleep(2500); continue; }
    if (signal.stopped) break;
    onUpdate(last);
    if (isFinal(last) || last.status === "draft") return last;
    if (last.scheduledAt && new Date(last.scheduledAt).getTime() > Date.now() + 5_000) return last;
    await sleepOrChange(i < 6 ? 1000 : 2500, id);
  }
  return last;
}
