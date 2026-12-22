import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { PublishError, StoreError, type Issue } from "@exora/workflow";
import { EngineError } from "@exora/workflow/runtime";
import type { Role } from "@exora/shared";
import type { AuthContext } from "./auth.guard";

export type Actor = AuthContext & { orgId: string; role: Role };

/* ------------------------------------------------------------------ pagination
 * Keyset pagination: stable while rows are added, and cheap on big tables. A cursor is opaque to clients: "<sort value>|<id>", base64url.
 * Lists answer { items, nextCursor }; nextCursor is null on the last page. */
export interface Page<T> { items: T[]; nextCursor: string | null }
export const encodeCursor = (sort: Date | bigint | number | string, id: string) => Buffer.from(`${sort instanceof Date ? sort.toISOString() : String(sort)}|${id}`).toString("base64url");
export function decodeCursor(c: string | undefined): { sort: string; id: string } | null {
  if (!c) return null;
  const raw = Buffer.from(c, "base64url").toString("utf8"), i = raw.indexOf("|");
  if (i < 1 || i === raw.length - 1) throw new BadRequestException("The cursor is not valid. Start again without one");
  return { sort: raw.slice(0, i), id: raw.slice(i + 1) };
}
/** Rows were fetched with `take: limit + 1`; this trims the extra one and builds the next cursor from the last row kept. */
export function pageOf<T>(rows: T[], limit: number, cursorOf: (row: T) => string): Page<T> {
  const more = rows.length > limit, items = more ? rows.slice(0, limit) : rows;
  return { items, nextCursor: more ? cursorOf(items[items.length - 1]) : null };
}
/** Newest-first keyset condition on (date column, id). */
export function beforeCursor(field: string, cursor: { sort: string; id: string } | null): Record<string, unknown> {
  if (!cursor) return {};
  const d = new Date(cursor.sort);
  if (Number.isNaN(d.getTime())) throw new BadRequestException("The cursor is not valid. Start again without one");
  return { OR: [{ [field]: { lt: d } }, { [field]: d, id: { lt: cursor.id } }] };
}
export const dateRange = (field: string, from?: string, to?: string) => (from || to ? { [field]: { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lt: new Date(to) } : {}) } } : {});

/* ------------------------------------------------------------------ errors
 * One mapping from the engine's own errors to the API's problem+json (problem.ts). Messages are written for people. */
const issueText = (i: Issue) => `${i.level}: ${i.message}${i.nodeId ? ` (node ${i.nodeId})` : ""}`;
export const issueDto = (i: Issue) => ({ level: i.level, code: i.code, message: i.message, nodeId: i.nodeId ?? null, edgeId: i.edgeId ?? null });
export function flowError(e: unknown): never {
  if (e instanceof StoreError) { if (e.code === "not_found") throw new NotFoundException(e.message); throw new ConflictException(e.message); }
  if (e instanceof PublishError) {
    if (e.code === "invalid") throw new UnprocessableEntityException({ message: e.message, errors: e.issues.map(issueText) });
    throw new ConflictException(e.message);
  }
  if (e instanceof EngineError) {
    const errors = e.problems.length ? e.problems : undefined;
    switch (e.code) {
      case "not_found": throw new NotFoundException(e.message);
      case "forbidden": throw new ForbiddenException(e.message);
      case "conflict": case "bad_state": case "not_runnable": throw new ConflictException(e.message);
      case "bad_trigger": throw new BadRequestException({ message: e.message, errors });
      default: throw new UnprocessableEntityException({ message: e.message, errors });   // bad_payload, unsupported
    }
  }
  if ((e as { code?: string }).code === "P2002") throw new ConflictException("That name is already used");
  throw e;
}
export async function guard<T>(fn: () => Promise<T>): Promise<T> { try { return await fn(); } catch (e) { return flowError(e); } }
