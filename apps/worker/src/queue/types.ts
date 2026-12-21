export interface JobSpec { queue: string; name: string; data: Record<string, unknown>; /** Adding a job with an id that already exists does nothing. */ jobId: string; }
export interface JobContext { name: string; data: Record<string, unknown>; attempt: number; maxAttempts: number; }
export type Handler = (job: JobContext) => Promise<void>;
export interface QueuePort {
  add(job: JobSpec): Promise<void>;
  process(queue: string, handler: Handler): void;
  close(): Promise<void>;
}
export const MAX_ATTEMPTS = 5;
