import { BadRequestException, ConflictException, HttpException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { tenantClient, type Prisma, type PrismaClient } from "@exora/db";
import { bareAddress, htmlToText, MissingVariables, renderEmail, textToHtml, UnknownVariables, type EmailParts } from "@exora/domain";
import {
  attachmentProblem, can, customerLookupDto, EMAIL_LIMITS, emailMessageDetailDto, emailMessageDto, messageIssue, TEMPLATE_VARIABLES,
  type BulkEmailBody, type CustomerLookupDto, type DraftBody, type EmailListQuery, type EmailMessageDetailDto, type EmailMessageDto, type SendEmailBody,
} from "@exora/shared";
import { createHash, randomUUID } from "node:crypto";
import { audit } from "../audit";
import { beforeCursor, decodeCursor, encodeCursor, pageOf, type Page } from "../flow-support";
import { RateLimiter } from "../security";
import { PRISMA } from "../tokens";
import { EmailAccountsService, type Actor, type Row as Mailbox } from "./accounts.service";

type Msg = Prisma.EmailMessageGetPayload<{ include: { attachments: { select: { id: true; filename: true; size: true } } } }>;
const INCLUDE = { attachments: { select: { id: true, filename: true, size: true }, orderBy: { filename: "asc" } } } as const;

/** What each provider lets through in one message, a little under its own limit (Gmail 25 MB and Graph 4 MB are the published ones). */
const attachmentBudget = (provider: string) => (provider === "outlook" ? 2.5 : 4) * 1024 * 1024;
const labelOf = (name: string) => TEMPLATE_VARIABLES.find((v) => v.name === name)?.label ?? name;
const today = () => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Karachi" }).format(new Date());
const dedupe = (xs: string[]) => [...new Set(xs.map((x) => x.trim().toLowerCase()))];
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Does the start of the file match what it says it is? A program renamed to .pdf is refused here, not trusted. */
function looksLike(contentType: string, b: Buffer): boolean {
  const is = (...sig: number[]) => sig.every((x, i) => b[i] === x);
  switch (contentType.toLowerCase()) {
    case "application/pdf": return is(0x25, 0x50, 0x44, 0x46);
    case "image/png": return is(0x89, 0x50, 0x4e, 0x47);
    case "image/jpeg": return is(0xff, 0xd8, 0xff);
    case "image/gif": return is(0x47, 0x49, 0x46, 0x38);
    case "image/webp": return is(0x52, 0x49, 0x46, 0x46) && b.subarray(8, 12).toString("latin1") === "WEBP";
    case "text/plain": case "text/csv": return !b.subarray(0, 4096).includes(0);
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": case "application/vnd.openxmlformats-officedocument.presentationml.presentation": return is(0x50, 0x4b, 0x03, 0x04);
    case "application/msword": case "application/vnd.ms-excel": case "application/vnd.ms-powerpoint": return is(0xd0, 0xcf, 0x11, 0xe0);
    default: return false;
  }
}

/** A batch id the same key always gives, so running a bulk send twice with one key finds its own earlier messages. */
const batchIdFor = (orgId: string, key: string) => { const h = createHash("sha256").update(`${orgId}:${key}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };

interface Prepared { subject: string; html: string; text: string }

/**
 * Writing, saving, scheduling and following email (docs/EMAIL_INTEGRATION.md §5). Nothing here talks to a provider: a message is a row in
 * `email_messages`, and the worker sends it. So pressing Send always answers at once with "queued", and the real outcome (accepted by the provider
 * or not) shows on the message a moment later.
 */
@Injectable()
export class EmailMessagesService {
  private readonly sendLimit = new RateLimiter(40, 5 * 60_000);
  private readonly bulkLimit = new RateLimiter(5, 10 * 60_000);
  private readonly testLimit = new RateLimiter(5, 10 * 60_000);
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient, @Inject(EmailAccountsService) private readonly accounts: EmailAccountsService) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }
  private manager(a: Actor) { return can(a.role, "email.manage"); }
  private throttle(l: RateLimiter, a: Actor) {
    if (l.blocked(a.userId)) throw new HttpException("You are sending very quickly. Please wait a minute or two and try again.", 429);
    l.record(a.userId);
  }

  /* ---- what each message looks like to the caller ---- */

  private dto(m: Msg, a: Actor): EmailMessageDto {
    const admin = this.manager(a);
    return emailMessageDto.parse({
      id: m.id, status: m.status, provider: m.provider, connectionId: m.connectionId, fromAddress: m.fromAddress, fromName: m.fromName,
      to: m.toAddresses, cc: m.ccAddresses, bcc: m.bccAddresses, replyTo: m.replyTo, subject: m.subject, attempts: m.attempts, maxAttempts: m.maxAttempts,
      nextAttemptAt: m.nextAttemptAt.toISOString(), scheduledAt: m.scheduledAt?.toISOString() ?? null, acceptedAt: m.acceptedAt?.toISOString() ?? null,
      providerMessageId: m.providerMessageId, issue: messageIssue({ provider: m.provider, status: m.status, code: m.errorCode }),
      detail: admin ? m.error : null, errorCode: admin ? m.errorCode : null,
      customerId: m.customerId, templateId: m.templateId, automationId: m.automationId, source: m.source, sourceRef: m.sourceRef, batchId: m.batchId, createdBy: m.createdBy, createdAt: m.createdAt.toISOString(),
      attachments: m.attachments,
    });
  }
  private detail(m: Msg, a: Actor): EmailMessageDetailDto {
    return emailMessageDetailDto.parse({ ...this.dto(m, a), bodyHtml: m.bodyHtml, bodyText: m.bodyText, variables: m.variables ?? {} });
  }

  /** Drafts are private to whoever wrote them. Everything else: your own, or all of them for someone with email.manage. */
  private visible(a: Actor): Prisma.EmailMessageWhereInput {
    return { OR: [{ status: "draft", createdBy: a.userId }, { status: { not: "draft" }, ...(this.manager(a) ? {} : { createdBy: a.userId }) }] };
  }
  private async load(a: Actor, id: string): Promise<Msg> {
    const m = await this.db(a.orgId).emailMessage.findFirst({ where: { id, ...this.visible(a) }, include: INCLUDE });
    if (!m) throw new NotFoundException("We could not find that email.");
    return m;
  }

  /* ---- reading ---- */

  async list(a: Actor, q: EmailListQuery): Promise<Page<EmailMessageDto>> {
    const cursor = decodeCursor(q.cursor);
    const and: Prisma.EmailMessageWhereInput[] = [this.visible(a)];
    if (q.status) and.push({ status: q.status });
    if (q.customerId) and.push({ customerId: q.customerId });
    if (q.accountId) and.push({ connectionId: q.accountId });
    if (q.source) and.push({ source: q.source });
    if (q.batchId) and.push({ batchId: q.batchId });
    if (q.q) and.push({ OR: [{ subject: { contains: q.q, mode: "insensitive" } }, { toAddresses: { has: q.q.toLowerCase() } }] });
    const rows = await this.db(a.orgId).emailMessage.findMany({ where: { AND: [...and, beforeCursor("createdAt", cursor)] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1, include: INCLUDE });
    const page = pageOf(rows, q.limit, (r) => encodeCursor(r.createdAt, r.id));
    return { items: page.items.map((m) => this.dto(m, a)), nextCursor: page.nextCursor };
  }
  async get(a: Actor, id: string) { return this.detail(await this.load(a, id), a); }

  /** A short list for the Compose screen's "who is this for" box. Name and email only. */
  async customers(a: Actor, q: string | undefined, id?: string): Promise<CustomerLookupDto[]> {
    const rows = await this.db(a.orgId).customer.findMany({ where: id ? { id } : q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } : {}, orderBy: { name: "asc" }, take: 20, select: { id: true, name: true, email: true } });
    return rows.map((r) => customerLookupDto.parse(r));
  }

  /* ---- building a message ---- */

  /** The details a template can use without being told: the company, the sender, today, and the customer. What the person typed wins. */
  private async values(a: Actor, acct: Mailbox | null, customerId: string | undefined, typed: Record<string, string>): Promise<Record<string, string>> {
    const [org, user, customer] = await Promise.all([
      this.prisma.organisation.findUnique({ where: { id: a.orgId }, select: { name: true } }),
      this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } }),
      customerId ? this.db(a.orgId).customer.findUnique({ where: { id: customerId }, select: { name: true, email: true } }) : null,
    ]);
    if (customerId && !customer) throw new NotFoundException("We could not find that customer.");
    return { company_name: org?.name ?? "", sender_name: acct?.senderName ?? user?.name ?? "", today: today(), ...(customer ? { customer_name: customer.name, customer_email: customer.email ?? "" } : {}), ...typed };
  }

  /** The words of the message: from the template, or as typed. Typed words win over the template's, so a person can adjust a template for one email. */
  private async parts(a: Actor, b: { templateId?: string; subject?: string; bodyHtml?: string; bodyText?: string }): Promise<EmailParts> {
    const t = b.templateId ? await this.db(a.orgId).emailTemplate.findUnique({ where: { id: b.templateId } }) : null;
    if (b.templateId && !t) throw new NotFoundException("We could not find that template.");
    const html = b.bodyHtml?.trim() ? b.bodyHtml : b.bodyText?.trim() ? textToHtml(b.bodyText) : t?.bodyHtml ?? "";
    const text = b.bodyText?.trim() ? b.bodyText : b.bodyHtml?.trim() ? "" : t?.bodyText ?? "";
    return { subject: b.subject?.trim() ? b.subject : t?.subject ?? "", bodyHtml: html, bodyText: text };
  }

  private render(p: EmailParts, values: Record<string, string>): Prepared {
    try {
      const r = renderEmail(p, values);
      if (!r.subject.trim()) throw new BadRequestException("Please add a subject.");
      if (!r.html.trim() && !r.text.trim()) throw new BadRequestException("Please write a message.");
      if (r.html.length > EMAIL_LIMITS.bodyHtml) throw new BadRequestException("This message is too long. Please shorten it.");
      return { subject: r.subject, html: r.html, text: r.text };
    } catch (e) {
      if (e instanceof MissingVariables) throw new BadRequestException({ message: `Please fill in: ${e.names.map(labelOf).join(", ")}.`, errors: e.names });
      if (e instanceof UnknownVariables) throw new BadRequestException({ message: `We don't recognise ${e.names.map((n) => `{{${n}}}`).join(", ")}. Use the Insert button to add details like the customer's name.`, errors: e.names });
      throw e;
    }
  }

  private from(acct: Mailbox) {
    const m = (acct.meta ?? {}) as { email?: string; from?: string };
    return { fromAddress: (m.email || (m.from ? bareAddress(m.from) : "")).toLowerCase(), fromName: acct.senderName };
  }

  private files(provider: string, list: SendEmailBody["attachments"], keptBytes = 0, keptCount = 0) {
    if (keptCount + list.length > EMAIL_LIMITS.attachments) throw new BadRequestException(`You can attach up to ${EMAIL_LIMITS.attachments} files.`);
    let total = keptBytes;
    const out = list.map((f) => {
      if (!BASE64.test(f.contentBase64)) throw new BadRequestException(`"${f.filename.slice(0, 40)}" could not be read. Please attach it again.`);
      const content = Buffer.from(f.contentBase64, "base64");
      const problem = attachmentProblem({ filename: f.filename, contentType: f.contentType, size: content.length });
      if (problem) throw new BadRequestException(problem);
      if (content.length > EMAIL_LIMITS.attachmentBytes) throw new BadRequestException(`"${f.filename.slice(0, 40)}" is too big. Each file can be up to ${EMAIL_LIMITS.attachmentBytes / 1024 / 1024} MB.`);
      if (!looksLike(f.contentType, content)) throw new BadRequestException(`"${f.filename.slice(0, 40)}" does not look like the kind of file it says it is.`);
      total += content.length;
      return { filename: f.filename, contentType: f.contentType.toLowerCase(), size: content.length, content };
    });
    if (total > attachmentBudget(provider)) throw new BadRequestException(`The files are too big to send together by ${provider === "outlook" ? "Outlook" : "email"}. Keep them under ${provider === "outlook" ? "2.5" : "4"} MB in all, or send a link instead.`);
    return out;
  }

  private sendTime(at: string | undefined): Date | null {
    if (!at) return null;
    const t = new Date(at), now = Date.now();
    if (!(t.getTime() > now)) throw new BadRequestException("Please choose a time in the future.");
    if (t.getTime() > now + EMAIL_LIMITS.scheduleDays * 86_400_000) throw new BadRequestException(`Emails can be scheduled up to ${EMAIL_LIMITS.scheduleDays} days ahead.`);
    return t;
  }

  /* ---- sending ---- */

  async send(a: Actor, b: SendEmailBody): Promise<EmailMessageDetailDto> {
    this.throttle(this.sendLimit, a);
    const db = this.db(a.orgId);
    if (b.idempotencyKey) { const prior = await db.emailMessage.findFirst({ where: { idempotencyKey: b.idempotencyKey }, include: INCLUDE }); if (prior) return this.detail(prior, a); }
    const acct = await this.accounts.resolveForSend(a, b.accountId);
    const draft = b.draftId ? await db.emailMessage.findFirst({ where: { id: b.draftId, status: "draft", createdBy: a.userId }, include: INCLUDE }) : null;
    if (b.draftId && !draft) throw new NotFoundException("We could not find that draft. It may have been sent already.");
    const kept = (draft?.attachments ?? []).filter((x) => b.keepAttachmentIds.includes(x.id));
    const out = this.render(await this.parts(a, b), await this.values(a, acct, b.customerId, b.variables));
    const files = this.files(acct.provider, b.attachments, kept.reduce((n, x) => n + x.size, 0), kept.length);
    const at = this.sendTime(b.sendAt), to = dedupe(b.to), cc = dedupe(b.cc).filter((x) => !to.includes(x)), bcc = dedupe(b.bcc).filter((x) => !to.includes(x) && !cc.includes(x));
    const data = {
      connectionId: acct.id, provider: acct.provider, ...this.from(acct), toAddresses: to, ccAddresses: cc, bccAddresses: bcc, replyTo: b.replyTo ?? null,
      subject: out.subject, bodyHtml: out.html, bodyText: out.text, variables: {}, status: "queued", attempts: 0, maxAttempts: EMAIL_LIMITS.maxAttempts,
      nextAttemptAt: at ?? new Date(), scheduledAt: at, lockedUntil: null, lockedBy: null, error: null, errorCode: null, idempotencyKey: b.idempotencyKey ?? null,
      customerId: b.customerId ?? null, templateId: b.templateId ?? null, source: "compose", createdBy: a.userId,
    } as const;
    try {
      const id = await db.$transaction(async (tx) => {
        let mid: string;
        if (draft) {
          await tx.emailAttachment.deleteMany({ where: { messageId: draft.id, id: { notIn: kept.map((x) => x.id) } } });
          mid = (await tx.emailMessage.update({ where: { id: draft.id }, data: data as never })).id;
        } else mid = (await tx.emailMessage.create({ data: { orgId: a.orgId, ...data } as never })).id;
        for (const f of files) await tx.emailAttachment.create({ data: { orgId: a.orgId, messageId: mid, filename: f.filename, contentType: f.contentType, size: f.size, content: f.content } as never });
        await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.queued", entity: "email_message", entityId: mid, meta: { provider: acct.provider, recipients: to.length + cc.length + bcc.length, scheduled: !!at, fromDraft: !!draft }, ip: a.ip, userAgent: a.userAgent });
        return mid;
      });
      return this.detail(await this.load(a, id), a);
    } catch (e) {
      // Two presses with one key at once: the second finds the first's message.
      if ((e as { code?: string }).code === "P2002" && b.idempotencyKey) { const prior = await db.emailMessage.findFirst({ where: { idempotencyKey: b.idempotencyKey }, include: INCLUDE }); if (prior) return this.detail(prior, a); }
      throw e;
    }
  }

  /** One message for each person, each from the same template, none able to see the others. Everything is checked before anything is queued. */
  async bulk(a: Actor, b: BulkEmailBody): Promise<{ batchId: string; queued: number; skipped: number }> {
    this.throttle(this.bulkLimit, a);
    const db = this.db(a.orgId), acct = await this.accounts.resolveForSend(a, b.accountId);
    const at = this.sendTime(b.sendAt), key = b.idempotencyKey ?? randomUUID(), batchId = batchIdFor(a.orgId, key);
    const addresses = b.recipients.map((r) => r.to.toLowerCase()), seen = new Set<string>(), dup = new Set<string>();
    for (const x of addresses) (seen.has(x) ? dup : seen).add(x);
    if (dup.size) throw new BadRequestException({ message: `These addresses are in the list more than once: ${[...dup].slice(0, 5).join(", ")}${dup.size > 5 ? " and more" : ""}. Each person can be on it once.`, errors: [...dup] });
    const t = await this.parts(a, { templateId: b.templateId });
    const ids = [...new Set(b.recipients.map((r) => r.customerId).filter((x): x is string => !!x))];
    const found = new Map((await db.customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } })).map((c) => [c.id, c]));
    if (ids.some((i) => !found.has(i))) throw new NotFoundException("One of the customers could not be found.");
    const [org, user] = await Promise.all([this.prisma.organisation.findUnique({ where: { id: a.orgId }, select: { name: true } }), this.prisma.user.findUnique({ where: { id: a.userId }, select: { name: true } })]);
    const rendered: Prepared[] = [];
    for (const [i, r] of b.recipients.entries()) {
      const c = r.customerId ? found.get(r.customerId) : undefined;
      const values = { company_name: org?.name ?? "", sender_name: acct.senderName ?? user?.name ?? "", today: today(), ...(c ? { customer_name: c.name, customer_email: c.email ?? "" } : {}), ...b.variables, ...r.variables };
      try { rendered.push(this.render(t, values)); }
      catch (e) { if (e instanceof BadRequestException) throw new BadRequestException({ message: `Recipient ${i + 1} (${r.to}): ${(e.getResponse() as { message?: string }).message ?? e.message}`, errors: [r.to] }); throw e; }
    }
    const keys = b.recipients.map((_, i) => `${key}:${i}`);
    const existing = new Set((await db.emailMessage.findMany({ where: { idempotencyKey: { in: keys } }, select: { idempotencyKey: true } })).map((x) => x.idempotencyKey));
    const from = this.from(acct);
    const queued = await db.$transaction(async (tx) => {
      let n = 0;
      for (const [i, r] of b.recipients.entries()) {
        if (existing.has(keys[i]!)) continue;
        const out = rendered[i]!;
        await tx.emailMessage.create({ data: { orgId: a.orgId, connectionId: acct.id, provider: acct.provider, ...from, toAddresses: [r.to.toLowerCase()], replyTo: b.replyTo ?? null, subject: out.subject, bodyHtml: out.html, bodyText: out.text,
          status: "queued", nextAttemptAt: at ?? new Date(), scheduledAt: at, maxAttempts: EMAIL_LIMITS.maxAttempts, idempotencyKey: keys[i], customerId: r.customerId ?? null, templateId: b.templateId, source: "bulk", batchId, createdBy: a.userId } as never });
        n++;
      }
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.bulk_queued", entity: "email_batch", entityId: batchId, meta: { provider: acct.provider, recipients: n, scheduled: !!at }, ip: a.ip, userAgent: a.userAgent });
      return n;
    });
    return { batchId, queued, skipped: b.recipients.length - queued };
  }

  /* ---- drafts ---- */

  /** Saves whatever has been typed. Nothing is required and `{{variables}}` stay as typed, so the draft can be finished later. */
  async saveDraft(a: Actor, b: DraftBody, id?: string): Promise<EmailMessageDetailDto> {
    const db = this.db(a.orgId);
    const prior = id ? await db.emailMessage.findFirst({ where: { id, status: "draft", createdBy: a.userId }, include: INCLUDE }) : null;
    if (id && !prior) throw new NotFoundException("We could not find that draft.");
    const acct = b.accountId ? await this.accounts.pick(a, b.accountId) : null;
    if (b.templateId && !(await db.emailTemplate.findUnique({ where: { id: b.templateId }, select: { id: true } }))) throw new NotFoundException("We could not find that template.");
    if (b.customerId && !(await db.customer.findUnique({ where: { id: b.customerId }, select: { id: true } }))) throw new NotFoundException("We could not find that customer.");
    const kept = (prior?.attachments ?? []).filter((x) => b.keepAttachmentIds.includes(x.id));
    const files = this.files(acct?.provider ?? "gmail", b.attachments, kept.reduce((n, x) => n + x.size, 0), kept.length);
    const data = { connectionId: acct?.id ?? null, ...(acct ? { provider: acct.provider, ...this.from(acct) } : { fromAddress: "", fromName: null }), toAddresses: dedupe(b.to), ccAddresses: dedupe(b.cc), bccAddresses: dedupe(b.bcc), replyTo: b.replyTo ?? null,
      subject: b.subject, bodyHtml: b.bodyHtml, bodyText: b.bodyText, variables: b.variables, templateId: b.templateId ?? null, customerId: b.customerId ?? null } as const;
    const mid = await db.$transaction(async (tx) => {
      let m: string;
      if (prior) {
        await tx.emailAttachment.deleteMany({ where: { messageId: prior.id, id: { notIn: kept.map((x) => x.id) } } });
        m = (await tx.emailMessage.update({ where: { id: prior.id }, data: data as never })).id;
      } else m = (await tx.emailMessage.create({ data: { orgId: a.orgId, provider: "email_smtp", status: "draft", source: "compose", createdBy: a.userId, ...data } as never })).id;
      for (const f of files) await tx.emailAttachment.create({ data: { orgId: a.orgId, messageId: m, filename: f.filename, contentType: f.contentType, size: f.size, content: f.content } as never });
      return m;
    });
    return this.detail(await this.load(a, mid), a);
  }
  async deleteDraft(a: Actor, id: string): Promise<void> {
    const r = await this.db(a.orgId).emailMessage.deleteMany({ where: { id, status: "draft", createdBy: a.userId } });
    if (!r.count) throw new NotFoundException("We could not find that draft.");
  }

  /* ---- after it is queued ---- */

  async cancel(a: Actor, id: string): Promise<EmailMessageDto> {
    const m = await this.load(a, id);
    if (m.status === "draft") throw new BadRequestException("A draft has not been sent. Delete it instead.");
    const r = await this.db(a.orgId).emailMessage.updateMany({ where: { id, status: "queued" }, data: { status: "cancelled", errorCode: "cancelled", error: null, nextAttemptAt: new Date() } });
    if (!r.count) throw new ConflictException("This email is already on its way or finished, so it can't be cancelled.");
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "email.cancelled", entity: "email_message", entityId: id, meta: {}, ip: a.ip, userAgent: a.userAgent });
    return this.dto(await this.load(a, id), a);
  }

  /** Sends a failed email again. One that was interrupted mid-send may have gone out, so that one needs the person to say they have looked. */
  async retry(a: Actor, id: string, confirm: boolean): Promise<EmailMessageDto> {
    const m = await this.load(a, id);
    if (m.status !== "failed") throw new ConflictException("Only an email that did not go out can be sent again.");
    if (m.errorCode === "unknown_outcome" && !confirm) throw new ConflictException({ message: "We can't be sure this email was not sent already. Please look in your Sent folder first. If it isn't there, confirm to send it again.", errors: ["confirm_needed"] } as never);
    const acct = m.connectionId ? await this.db(a.orgId).connection.findUnique({ where: { id: m.connectionId } }) : null;
    if (!acct || acct.status === "disconnected") throw new ConflictException("The email account used for this message has been removed. Please write the message again with a connected account.");
    if (acct.status !== "connected") throw new ConflictException(messageIssue({ provider: m.provider, status: "failed", code: "auth" })!.message);
    const stored = await this.db(a.orgId).emailAttachment.count({ where: { messageId: id, content: null } });
    if (stored) throw new ConflictException("An attachment is no longer stored. Please write the message again.");
    const r = await this.db(a.orgId).emailMessage.updateMany({ where: { id, status: "failed" }, data: { status: "queued", attempts: 0, nextAttemptAt: new Date(), error: null, errorCode: null, lockedUntil: null, lockedBy: null } });
    if (!r.count) throw new ConflictException("This email was already sent again.");
    await audit(this.prisma, { orgId: a.orgId, actorUserId: a.userId, action: "email.retried", entity: "email_message", entityId: id, meta: { confirmedMaybeSent: m.errorCode === "unknown_outcome" }, ip: a.ip, userAgent: a.userAgent });
    return this.dto(await this.load(a, id), a);
  }

  /** A real message to yourself through the account, so "Connected" means "I received it". It is queued like any other and its outcome shows in the activity. */
  async test(a: Actor, accountId: string, to: string | undefined): Promise<EmailMessageDto> {
    this.throttle(this.testLimit, a);
    const acct = await this.accounts.resolveForSend(a, accountId);
    const me = (await this.prisma.user.findUnique({ where: { id: a.userId }, select: { email: true } }))?.email?.toLowerCase();
    const target = (to ?? me ?? "").toLowerCase();
    if (!target) throw new BadRequestException("Tell us which address to send the test to.");
    if (target !== me && !this.manager(a)) throw new BadRequestException("A test email can only be sent to your own address.");
    const html = "<p>This is a test email from Exora.</p><p>If you are reading it, your email account is connected and ready to send messages from Exora.</p>";
    const m = await this.db(a.orgId).$transaction(async (tx) => {
      const row = await tx.emailMessage.create({ data: { orgId: a.orgId, connectionId: acct.id, provider: acct.provider, ...this.from(acct), toAddresses: [target], subject: "Your Exora email test", bodyHtml: html, bodyText: htmlToText(html),
        status: "queued", nextAttemptAt: new Date(), maxAttempts: 2, source: "test", createdBy: a.userId } as never, include: INCLUDE });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.test_queued", entity: "email_message", entityId: row.id, meta: { provider: acct.provider }, ip: a.ip, userAgent: a.userAgent });
      return row;
    });
    return this.dto(m as Msg, a);
  }
}
