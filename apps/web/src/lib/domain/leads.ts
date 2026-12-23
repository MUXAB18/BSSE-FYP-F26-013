import { diffDays } from "../format";
import type { CrmTask, Lead, LeadStage } from "../types";

export const LEAD_STAGES: { code: LeadStage; label: string }[] = [
  { code: "new", label: "New" }, { code: "contacted", label: "Contacted" }, { code: "sampling", label: "Sample sent" },
  { code: "quoted", label: "Quoted" }, { code: "won", label: "Won" },
];
export const stageLabel = (s: LeadStage) => (s === "lost" ? "Lost" : LEAD_STAGES.find((x) => x.code === s)!.label);
export const isOpen = (l: Lead) => l.stage !== "won" && l.stage !== "lost";
/** A company becomes a customer after a price has been agreed. */
export const canConvert = (l: Lead) => !l.buyerId && l.stage === "quoted";

/** The next thing to do: earliest unfinished task. */
export const nextTask = (tasks: CrmTask[]): CrmTask | undefined =>
  tasks.filter((t) => !t.done).sort((a, b) => a.due.localeCompare(b.due))[0];

export interface LeadScore { score: number; grade: "Hot" | "Warm" | "Cold"; reasons: { text: string; points: number; max: number }[]; }

/** Rule-based and explainable: the five parts below always add up to the score. */
/** `cut` is where a lead counts as Hot and Warm; the defaults are 75 and 50. */
export function scoreLead(l: Lead, today: string, cut: { hot: number; warm: number } = { hot: 75, warm: 50 }): LeadScore {
  const step = { new: 8, contacted: 16, sampling: 25, quoted: 30, won: 30, lost: 0 }[l.stage];
  const size = l.quantity >= 5000 ? 25 : l.quantity >= 2000 ? 18 : l.quantity >= 500 ? 10 : 4;
  const theirs = l.crm.messages.filter((m) => m.from === "them").map((m) => m.at).sort().at(-1);
  const quiet = theirs ? diffDays(theirs, today) : null;
  const reply = quiet === null ? 0 : quiet <= 3 ? 25 : quiet <= 10 ? 16 : quiet <= 21 ? 8 : 2;
  const main = l.crm.contacts[0];
  const reach = (main?.email ? 5 : 0) + (main?.phone ? 5 : 0);
  const next = nextTask(l.crm.tasks);
  const plan = !next ? 0 : next.due >= today ? 10 : 3;
  const score = step + size + reply + reach + plan;
  return {
    score, grade: score >= cut.hot ? "Hot" : score >= cut.warm ? "Warm" : "Cold",
    reasons: [
      { text: `Stage: ${stageLabel(l.stage).toLowerCase()}`, points: step, max: 30 },
      { text: `Wants ${l.quantity.toLocaleString("en-US")} pieces`, points: size, max: 25 },
      { text: quiet === null ? "Has not replied yet" : quiet <= 0 ? "Replied today" : `Last reply ${quiet} ${quiet === 1 ? "day" : "days"} ago`, points: reply, max: 25 },
      { text: reach === 10 ? "Email and phone known" : "Contact details missing", points: reach, max: 10 },
      { text: !next ? "No next step planned" : next.due >= today ? "Next step planned" : "Next step is overdue", points: plan, max: 10 },
    ],
  };
}
