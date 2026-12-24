/** Pure rules of the offline queue (F-WRK-04). Kept free of React and SQLite so they can be tested on their own. */

import type { SyncCommand } from '@exora/shared';

export type CommandType = SyncCommand['type'];
export interface Photo { id: string; mime: 'image/jpeg'; base64: string }

export interface QueuedCommand {
  idempotencyKey: string;
  type: CommandType;
  occurredAt: string;
  data: Record<string, unknown> & { lotStageId?: string | null; qtyDone?: number; qtyRejected?: number; photos?: Photo[] };
}
export interface OutboxRow extends QueuedCommand { state: 'pending' | 'rejected'; code: string | null; message: string | null; attempts: number }

export interface CommandResult { idempotencyKey: string | null; status: 'applied' | 'duplicate' | 'late_entry' | 'rejected'; code?: string; message?: string }

export interface Task {
  lotStageId: string; lotId: string; lotNo: number; lotQty: number; qrToken: string;
  orderCode: string; description: string; sku: string | null;
  stage: { code: string; seq: number; nameEn: string; nameUr: string | null };
  status: 'pending' | 'in_progress' | 'done' | 'skipped';
  qtyDone: number; qtyRejected: number; qtyIn?: number; shipBy: string | null;
}

/** Splits the queue into batches the API accepts: at most `maxCommands` each, and no more than `maxBytes` of payload (photos are big). Order is kept. */
export function toBatches(rows: QueuedCommand[], maxCommands = 20, maxBytes = 2_500_000): QueuedCommand[][] {
  const out: QueuedCommand[][] = [];
  let cur: QueuedCommand[] = [], size = 0;
  for (const r of rows) {
    const n = JSON.stringify(r).length;
    if (cur.length && (cur.length >= maxCommands || size + n > maxBytes)) { out.push(cur); cur = []; size = 0; }
    cur.push(r); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** What to do with each sent command: forget it (the server has it, or already had it), or keep it flagged because the server refused it for good. */
export function settle(sent: QueuedCommand[], results: CommandResult[]): { done: string[]; rejected: { key: string; code: string; message: string }[]; unanswered: string[] } {
  const byKey = new Map(results.filter((r) => r.idempotencyKey).map((r) => [r.idempotencyKey as string, r]));
  const done: string[] = [], rejected: { key: string; code: string; message: string }[] = [], unanswered: string[] = [];
  for (const c of sent) {
    const r = byKey.get(c.idempotencyKey);
    if (!r) unanswered.push(c.idempotencyKey);
    else if (r.status === 'rejected') rejected.push({ key: c.idempotencyKey, code: r.code ?? 'rejected', message: r.message ?? '' });
    else done.push(c.idempotencyKey);
  }
  return { done, rejected, unanswered };
}

/** The task as the worker should see it right now: the server's numbers plus whatever is still waiting in the queue. */
export function withPending(task: Task, pending: QueuedCommand[]): Task {
  let { qtyDone, qtyRejected, status } = task;
  for (const c of pending) {
    if (c.data.lotStageId !== task.lotStageId) continue;
    if (c.type === 'progress.record') { qtyDone += Number(c.data.qtyDone ?? 0); qtyRejected += Number(c.data.qtyRejected ?? 0); if (status === 'pending') status = 'in_progress'; }
    if (c.type === 'stage.complete') status = 'done';
  }
  return { ...task, qtyDone, qtyRejected, status };
}

/** How many more pieces this task can take: the lot for a first stage, otherwise what the stage before has handed over. */
export function remaining(task: Task): number {
  const cap = task.qtyIn !== undefined && task.qtyIn > 0 ? task.qtyIn : task.lotQty;
  return Math.max(0, cap - task.qtyDone - task.qtyRejected);
}

/** Number-pad input: digits only, no leading zeros, capped. */
export function typeDigit(current: string, key: string, max = 1_000_000): string {
  if (key === 'back') return current.slice(0, -1);
  if (!/^\d$/.test(key)) return current;
  const next = (current === '0' ? '' : current) + key;
  return Number(next) > max ? current : next;
}

/** The finished ratio for the progress ring (0..1). */
export function ringFraction(task: Pick<Task, 'qtyDone' | 'lotQty' | 'status'>): number {
  if (task.status === 'done') return 1;
  return task.lotQty > 0 ? Math.min(1, task.qtyDone / task.lotQty) : 0;
}

/** Pick the stage to open after a QR scan: the one in progress, else the first waiting one, else the first shown. */
export function pickScanned(tasks: Task[]): Task | null {
  return tasks.find((t) => t.status === 'in_progress') ?? tasks.find((t) => t.status === 'pending') ?? tasks[0] ?? null;
}

/** Tasks that appeared since the worker last looked: the "new assignment" marker (F-WRK-08). */
export const newTaskIds = (tasks: Task[], seen: ReadonlySet<string>) => tasks.filter((t) => !seen.has(t.lotStageId)).map((t) => t.lotStageId);
