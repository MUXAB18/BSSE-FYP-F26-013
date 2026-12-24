import { z } from "zod";

/**
 * Mobile sync contract (docs/API.md, "Mobile sync"). The phone queues commands while offline and sends them in batches.
 * Every command carries its own idempotency key, so a batch that is sent twice changes nothing the second time.
 */
const uuid = z.string().uuid();
export const idempotencyKey = z.string().min(8).max(100).regex(/^[A-Za-z0-9._:-]+$/);

export const MAX_PHOTO_BYTES = 512 * 1024;
export const MAX_PHOTOS = 3;
export const photoUpload = z.object({
  id: uuid,
  mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
  /** Base64 of the already-shrunk picture. The phone strips EXIF before it queues the command. */
  base64: z.string().min(1).max(Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 8),
}).strict();
export type PhotoUpload = z.infer<typeof photoUpload>;

const occurredAt = z.string().datetime({ offset: true });
const base = { idempotencyKey, occurredAt };

export const progressRecordCommand = z.object({
  ...base, type: z.literal("progress.record"),
  data: z.object({
    lotStageId: uuid,
    qtyDone: z.number().int().min(0).max(1_000_000),
    qtyRejected: z.number().int().min(0).max(1_000_000),
    note: z.string().max(500).nullish(),
    photos: z.array(photoUpload).max(MAX_PHOTOS).default([]),
  }).strict().refine((d) => d.qtyDone + d.qtyRejected > 0, { message: "Send at least one piece" }),
}).strict();

export const stageCompleteCommand = z.object({
  ...base, type: z.literal("stage.complete"),
  data: z.object({ lotStageId: uuid, note: z.string().max(500).nullish() }).strict(),
}).strict();

export const ISSUE_KINDS = ["material", "machine", "quality", "other"] as const;
export const issueKindSchema = z.enum(ISSUE_KINDS);
export const issueReportCommand = z.object({
  ...base, type: z.literal("issue.report"),
  data: z.object({
    lotStageId: uuid.nullish(),
    kind: issueKindSchema,
    description: z.string().trim().min(1).max(2000),
    photos: z.array(photoUpload).max(MAX_PHOTOS).default([]),
  }).strict(),
}).strict();

export const syncCommand = z.discriminatedUnion("type", [progressRecordCommand, stageCompleteCommand, issueReportCommand]);
export type SyncCommand = z.infer<typeof syncCommand>;

export const MAX_COMMANDS_PER_PUSH = 50;
/** The envelope is parsed first, so one malformed command is rejected on its own and does not fail the batch. */
export const syncPushBody = z.object({
  deviceId: z.string().min(1).max(100),
  commands: z.array(z.unknown()).min(1).max(MAX_COMMANDS_PER_PUSH),
}).strict();

export type CommandStatus = "applied" | "duplicate" | "late_entry" | "rejected";
export interface CommandResult { idempotencyKey: string | null; status: CommandStatus; code?: string; message?: string }

export const LATE_ENTRY_HOURS = 24;

/** Whether a pieces update fits the lot: done + rejected so far, plus this update, may not pass the lot size. */
export function fitsLot(lotQty: number, so: { done: number; rejected: number }, add: { done: number; rejected: number }): boolean {
  return so.done + so.rejected + add.done + add.rejected <= lotQty;
}

export interface TaskDto {
  lotStageId: string; lotId: string; lotNo: number; lotQty: number; qrToken: string;
  orderCode: string; description: string; sku: string | null;
  stage: { code: string; seq: number; nameEn: string; nameUr: string | null };
  status: "pending" | "in_progress" | "done" | "skipped";
  qtyDone: number; qtyRejected: number; shipBy: string | null;
}
export interface PullResponse { serverTime: string; tasks: TaskDto[] }

export const listQuery = z.object({ status: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
