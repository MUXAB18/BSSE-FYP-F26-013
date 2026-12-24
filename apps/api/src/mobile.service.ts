import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { type PrismaClient, tenantClient } from "@exora/db";
import { LATE_ENTRY_HOURS, MAX_PHOTO_BYTES, fitsLot, syncCommand, type CommandResult, type PhotoUpload, type PullResponse, type Role, type SyncCommand, type TaskDto } from "@exora/shared";
import type { AuthContext } from "./auth.guard";
import { ApprovalsService } from "./approvals.service";
import { PRISMA } from "./tokens";

type Actor = AuthContext & { orgId: string; role: Role };
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const EXPORTER_ROLES: Role[] = ["owner", "manager", "supervisor"];
/** A rejection is a decision about the command, not an error: the phone must not retry it. */
class Rejected extends Error { constructor(readonly code: string, message: string) { super(message); } }

/**
 * The phone's side of production tracking (F-WRK-01..04, 06, 08). Quantities only ever change by appending a progress event inside the same
 * transaction that locks the lot stage, so two phones updating together cannot count past the lot size, and a retried command (same key) is a no-op.
 */
@Injectable()
export class MobileService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(ApprovalsService) private readonly approvals: ApprovalsService) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }
  private tx<T>(orgId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.org_id', ${orgId}, true)`; return fn(tx); });
  }

  /** Which lot stages this person may see and update: a vendor's own, a worker's section, or (for exporter staff) all. */
  async scope(a: Actor): Promise<{ vendorId?: string; sectionId?: string; assigneeType?: "section" } | { none: true } | Record<string, never>> {
    const m = await this.prisma.membership.findUnique({ where: { orgId_userId: { orgId: a.orgId, userId: a.userId } } });
    if (a.role === "vendor_admin" || a.role === "vendor_worker") return m?.vendorId ? { vendorId: m.vendorId } : { none: true };
    if (a.role === "worker") return m?.sectionId ? { sectionId: m.sectionId } : { assigneeType: "section" };
    return {};
  }
  private where(s: Awaited<ReturnType<MobileService["scope"]>>) { return "none" in s ? { id: "00000000-0000-0000-0000-000000000000" } : s; }

  private toTask(ls: { id: string; status: TaskDto["status"]; qtyDone: number; qtyRejected: number; lot: { id: string; lotNo: number; quantity: number; qrToken: string; orderLine: { description: string; sku: string | null; order: { code: string; promisedShipDate: Date | null; requestedShipDate: Date | null } } }; orderStage: { code: string; seq: number; nameEn: string; nameUr: string | null } }): TaskDto {
    const o = ls.lot.orderLine.order;
    return {
      lotStageId: ls.id, lotId: ls.lot.id, lotNo: ls.lot.lotNo, lotQty: ls.lot.quantity, qrToken: ls.lot.qrToken,
      orderCode: o.code, description: ls.lot.orderLine.description, sku: ls.lot.orderLine.sku,
      stage: { code: ls.orderStage.code, seq: ls.orderStage.seq, nameEn: ls.orderStage.nameEn, nameUr: ls.orderStage.nameUr },
      status: ls.status, qtyDone: ls.qtyDone, qtyRejected: ls.qtyRejected, shipBy: day(o.promisedShipDate ?? o.requestedShipDate),
    };
  }
  private include = { lot: { include: { orderLine: { include: { order: true } } } }, orderStage: true } as const;

  /** F-WRK-01/02: every open task for this person, with the QR token so the phone can resolve a scan offline. No buyer or vendor names. */
  async pull(a: Actor): Promise<PullResponse> {
    const rows = await this.db(a.orgId).lotStage.findMany({
      where: { ...this.where(await this.scope(a)), status: { in: ["pending", "in_progress"] }, lot: { status: { in: ["planned", "in_progress"] }, orderLine: { order: { status: { in: ["confirmed", "in_production"] } } } } } as never,
      include: this.include, orderBy: [{ lot: { orderLine: { order: { code: "asc" } } } }, { lot: { lotNo: "asc" } }, { orderStage: { seq: "asc" } }] as never, take: 500,
    });
    return { serverTime: new Date().toISOString(), tasks: (rows as never as Parameters<MobileService["toTask"]>[0][]).map((r) => this.toTask(r)) };
  }

  /** The tasks of the lot behind a QR token (online fallback for a scan the phone cannot resolve locally). */
  async byQr(a: Actor, token: string) {
    const rows = await this.db(a.orgId).lotStage.findMany({ where: { ...this.where(await this.scope(a)), lot: { qrToken: token } } as never, include: this.include, orderBy: { orderStage: { seq: "asc" } } as never });
    if (!rows.length) throw new NotFoundException("Unknown lot");
    return { tasks: (rows as never as Parameters<MobileService["toTask"]>[0][]).map((r) => this.toTask(r)) };
  }

  /** F-WRK-04: each command is independent. A bad one is rejected on its own and the rest still apply. */
  async push(a: Actor, deviceId: string, commands: unknown[]): Promise<{ results: CommandResult[]; serverTime: string }> {
    const results: CommandResult[] = [];
    for (const raw of commands) {
      const key = typeof (raw as { idempotencyKey?: unknown } | null)?.idempotencyKey === "string" ? (raw as { idempotencyKey: string }).idempotencyKey : null;
      const parsed = syncCommand.safeParse(raw);
      if (!parsed.success) { results.push({ idempotencyKey: key, status: "rejected", code: "invalid", message: parsed.error.issues[0]?.message ?? "Invalid command" }); continue; }
      try {
        results.push(await this.apply(a, deviceId, parsed.data));
        await this.askForVerification(a, parsed.data);
      }
      catch (e) {
        if (e instanceof Rejected) results.push({ idempotencyKey: parsed.data.idempotencyKey, status: "rejected", code: e.code, message: e.message });
        else throw e; // a database failure must fail the request so the phone retries the whole batch (safe: keys make it idempotent)
      }
    }
    return { results, serverTime: new Date().toISOString() };
  }

  /**
   * Photos from the floor are evidence, and evidence is checked by someone else: a report with photos from anyone who is not the exporter's staff
   * asks for verification in the approval center. The progress event itself is never changed (AGENTS.md rule 5); the decision is its own record.
   * Run after the command is saved, and again for a duplicate, so a failure here is repaired by the phone's retry. The key makes it happen once.
   */
  private async askForVerification(a: Actor, c: SyncCommand) {
    if (c.type !== "progress.record" || !c.data.photos.length || EXPORTER_ROLES.includes(a.role)) return;
    const event = await this.db(a.orgId).progressEvent.findFirst({
      where: { idempotencyKey: c.idempotencyKey, actorUserId: a.userId } as never,
      include: { lotStage: { include: { lot: { include: { orderLine: { include: { order: true } } } }, orderStage: true } } } as never,
    }) as unknown as { id: string; qty: number; kind: string; photoFileIds: string[]; lotStage: { lot: { lotNo: number; orderLine: { order: { code: string } } }; orderStage: { nameEn: string } } } | null;
    if (!event?.photoFileIds.length) return;
    const ls = event.lotStage;
    await this.approvals.create({ orgId: a.orgId, userId: a.userId, role: a.role }, {
      kind: "evidence_verification", entityType: "progress_event", entityId: event.id, action: "Check the photo evidence",
      title: `${ls.lot.orderLine.order.code} · Lot ${ls.lot.lotNo} · ${ls.orderStage.nameEn}: ${event.qty} ${event.kind === "reject" ? "rejected" : "done"}`,
      payload: { qty: event.qty, kind: event.kind }, evidence: event.photoFileIds.map((ref, i) => ({ kind: "file" as const, label: `Photo ${i + 1}`, ref })),
      expiresInHours: 168, onExpiry: "escalate", idempotencyKey: `evidence:${event.id}`,
    });
  }

  private async apply(a: Actor, deviceId: string, c: SyncCommand): Promise<CommandResult> {
    const when = new Date(c.occurredAt), now = new Date();
    const occurredAt = when.getTime() > now.getTime() + 600_000 ? now : when; // a phone clock set ahead is clamped
    const late = now.getTime() - occurredAt.getTime() > LATE_ENTRY_HOURS * 3_600_000;
    return this.tx(a.orgId, async (tx) => {
      if (await tx.progressEvent.findFirst({ where: { orgId: a.orgId, idempotencyKey: c.idempotencyKey }, select: { id: true } })
        || (c.type === "issue.report" && await tx.issue.findFirst({ where: { orgId: a.orgId, idempotencyKey: c.idempotencyKey }, select: { id: true } }))) {
        return { idempotencyKey: c.idempotencyKey, status: "duplicate" as const };
      }
      if (c.type === "issue.report") return this.issue(tx, a, c, occurredAt);
      const scope = this.where(await this.scope(a));
      const ls = await tx.lotStage.findFirst({ where: { id: c.data.lotStageId, orgId: a.orgId, ...scope } as never, include: { lot: true, orderStage: true } });
      if (!ls) throw new Rejected("not_found", "This task is not assigned to you");
      await tx.$queryRaw`SELECT id FROM lot_stages WHERE id = ${ls.id}::uuid FOR UPDATE`;
      const cur = await tx.lotStage.findUniqueOrThrow({ where: { id: ls.id } });
      if (cur.status === "done" || cur.status === "skipped") throw new Rejected("stage_closed", "This stage is already finished");
      const ev = { orgId: a.orgId, lotStageId: ls.id, actorUserId: a.userId, deviceId, occurredAt, photoFileIds: [] as string[] };

      if (c.type === "stage.complete") {
        await tx.progressEvent.create({ data: { ...ev, kind: "complete", qty: 0, idempotencyKey: c.idempotencyKey, note: c.data.note ?? null } });
        await tx.lotStage.update({ where: { id: ls.id }, data: { status: "done", completedAt: now, startedAt: cur.startedAt ?? now } });
        await this.notifyStaff(tx, a, "stage.done", `Lot ${ls.lot.lotNo}: ${ls.orderStage.nameEn} finished`, null, "lot_stage", ls.id);
        await this.notifyBuyers(tx, a, ls.orderStageId, ls.orderStage.nameEn);
        await tx.outbox.create({ data: { orgId: a.orgId, topic: "lot.stage_progress", aggregateId: ls.id, payload: { lotStageId: ls.id, deltaDone: 0, deltaRejected: 0, totalDone: cur.qtyDone, totalRejected: cur.qtyRejected, completed: true } } });
        return { idempotencyKey: c.idempotencyKey, status: "applied" as const };
      }

      const { qtyDone, qtyRejected, note } = c.data;
      // How many pieces can this stage handle? The first stage of a lot takes the whole lot. Every later one takes what the stage before it has finished
      // (qty_in grows as pieces arrive), and the database refuses done + rejected above it (lot_stages_qty_fit).
      const siblings = await tx.lotStage.findMany({ where: { lotId: ls.lotId, orgId: a.orgId }, include: { orderStage: true }, orderBy: { orderStage: { seq: "asc" } } });
      const at = siblings.findIndex((x) => x.id === ls.id), next = siblings[at + 1];
      const qtyIn = at === 0 ? ls.lot.quantity : cur.qtyIn;
      if (!fitsLot(qtyIn, { done: cur.qtyDone, rejected: cur.qtyRejected }, { done: qtyDone, rejected: qtyRejected })) throw new Rejected(qtyIn === 0 ? "no_input" : "over_quantity", qtyIn === 0 ? "No pieces have reached this stage yet" : "More pieces than this stage has received");
      const photoIds = await this.savePhotos(tx, a, c.data.photos);
      // Two events when both numbers move: the append-only log keeps "made" and "rejected" apart. A key is reused with a suffix for the second.
      if (qtyDone > 0) await tx.progressEvent.create({ data: { ...ev, kind: late ? "late_entry" : "progress", qty: qtyDone, idempotencyKey: c.idempotencyKey, note: note ?? null, photoFileIds: photoIds } });
      if (qtyRejected > 0) await tx.progressEvent.create({ data: { ...ev, kind: "reject", qty: qtyRejected, idempotencyKey: qtyDone > 0 ? `${c.idempotencyKey}:r` : c.idempotencyKey, note: note ?? null, photoFileIds: qtyDone > 0 ? [] : photoIds } });
      await tx.lotStage.update({ where: { id: ls.id }, data: { qtyIn, qtyDone: { increment: qtyDone }, qtyRejected: { increment: qtyRejected }, status: "in_progress", startedAt: cur.startedAt ?? now } });
      if (next && qtyDone > 0) await tx.lotStage.update({ where: { id: next.id }, data: { qtyIn: { increment: qtyDone } } });
      if (ls.lot.status === "planned") await tx.lot.update({ where: { id: ls.lotId }, data: { status: "in_progress" } });
      // The first piece made on a confirmed order moves it into production (F-ORD-02).
      await tx.order.updateMany({ where: { orgId: a.orgId, status: "confirmed", lines: { some: { lots: { some: { id: ls.lotId } } } } }, data: { status: "in_production" } });
      await tx.outbox.create({ data: { orgId: a.orgId, topic: "lot.stage_progress", aggregateId: ls.id, payload: { lotStageId: ls.id, deltaDone: qtyDone, deltaRejected: qtyRejected, totalDone: cur.qtyDone + qtyDone, totalRejected: cur.qtyRejected + qtyRejected, completed: false } } });
      return { idempotencyKey: c.idempotencyKey, status: late ? ("late_entry" as const) : ("applied" as const) };
    });
  }

  private async issue(tx: Tx, a: Actor, c: Extract<SyncCommand, { type: "issue.report" }>, occurredAt: Date): Promise<CommandResult> {
    let lotLabel = "";
    if (c.data.lotStageId) {
      const ls = await tx.lotStage.findFirst({ where: { id: c.data.lotStageId, orgId: a.orgId, ...this.where(await this.scope(a)) } as never, include: { lot: true, orderStage: true } });
      if (!ls) throw new Rejected("not_found", "This task is not assigned to you");
      lotLabel = `Lot ${ls.lot.lotNo} · ${ls.orderStage.nameEn}`;
    }
    const photoIds = await this.savePhotos(tx, a, c.data.photos);
    const row = await tx.issue.create({ data: { orgId: a.orgId, lotStageId: c.data.lotStageId ?? null, kind: c.data.kind, description: c.data.description, reportedBy: a.userId, idempotencyKey: c.idempotencyKey, photoFileIds: photoIds, occurredAt } });
    await this.notifyStaff(tx, a, "issue.reported", `Issue: ${c.data.kind}${lotLabel ? ` (${lotLabel})` : ""}`, c.data.description.slice(0, 200), "issue", row.id);
    return { idempotencyKey: c.idempotencyKey, status: "applied" };
  }

  /** Photos are stored once per client-chosen id. The size is checked on the decoded bytes, not on the claim. */
  private async savePhotos(tx: Tx, a: Actor, photos: PhotoUpload[]): Promise<string[]> {
    const ids: string[] = [];
    for (const p of photos) {
      const data = Buffer.from(p.base64, "base64");
      if (data.length === 0 || data.length > MAX_PHOTO_BYTES) throw new Rejected("photo_size", "Photo is too large");
      await tx.storedFile.createMany({ data: [{ id: p.id, orgId: a.orgId, mime: p.mime, sizeBytes: data.length, data, createdBy: a.userId }], skipDuplicates: true });
      ids.push(p.id);
    }
    return ids;
  }

  private async notifyStaff(tx: Tx, a: Actor, kind: string, title: string, body: string | null, entity: string, entityId: string) {
    const staff = await tx.membership.findMany({ where: { orgId: a.orgId, status: "active", role: { in: EXPORTER_ROLES }, userId: { not: a.userId } }, select: { userId: true } });
    if (staff.length) await tx.notification.createMany({ data: staff.map((s) => ({ orgId: a.orgId, userId: s.userId, kind, title, body, entity, entityId })) });
  }

  /** When the last lot has finished a stage, the customer's own app users hear about it. Only the order code and the stage name leave: nothing about who did the work. */
  private async notifyBuyers(tx: Tx, a: Actor, orderStageId: string, stageName: string) {
    if (await tx.lotStage.count({ where: { orgId: a.orgId, orderStageId, status: { notIn: ["done", "skipped"] } } })) return;
    const os = await tx.orderStage.findUnique({ where: { id: orderStageId }, include: { orderLine: { include: { order: true } } } });
    const order = os?.orderLine.order;
    if (!order) return;
    const buyers = await tx.membership.findMany({ where: { orgId: a.orgId, status: "active", role: { in: ["buyer_admin", "buyer_viewer"] }, customerId: order.customerId }, select: { userId: true } });
    if (buyers.length) await tx.notification.createMany({ data: buyers.map((b) => ({ orgId: a.orgId, userId: b.userId, kind: "order.stage_done", title: `${order.code}: ${stageName} complete`, body: null, entity: "order", entityId: order.id })) });
  }

  /* ---------- Issues and notifications ---------- */
  async issues(a: Actor, status?: string) {
    const own = !EXPORTER_ROLES.includes(a.role);
    const rows = await this.db(a.orgId).issue.findMany({ where: { ...(own ? { reportedBy: a.userId } : {}), ...(status === "open" || status === "resolved" ? { status } : {}) } as never, orderBy: { createdAt: "desc" }, take: 100 });
    return rows.map((i) => ({ id: i.id, kind: i.kind, description: i.description, status: i.status, lotStageId: i.lotStageId, photoCount: i.photoFileIds.length, createdAt: iso(i.createdAt), resolvedAt: iso(i.resolvedAt) }));
  }
  async resolveIssue(a: Actor, id: string) {
    const r = await this.db(a.orgId).issue.updateMany({ where: { id, status: "open" } as never, data: { status: "resolved", resolvedAt: new Date(), resolvedBy: a.userId } as never });
    if (!r.count && !(await this.db(a.orgId).issue.findFirst({ where: { id } as never }))) throw new NotFoundException("Issue not found");
    return { id, status: "resolved" as const };
  }
  async notifications(a: Actor) {
    const rows = await this.db(a.orgId).notification.findMany({ where: { userId: a.userId } as never, orderBy: { createdAt: "desc" }, take: 100 });
    return { unread: rows.filter((n) => !n.readAt).length, items: rows.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, entity: n.entity, entityId: n.entityId, read: !!n.readAt, createdAt: iso(n.createdAt) })) };
  }
  async markRead(a: Actor) {
    const r = await this.db(a.orgId).notification.updateMany({ where: { userId: a.userId, readAt: null } as never, data: { readAt: new Date() } as never });
    return { marked: r.count };
  }
}
