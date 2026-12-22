import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { tenantClient, type PrismaClient } from "@exora/db";
import { htmlToText, MissingVariables, renderEmail, templateVariables, UnknownVariables } from "@exora/domain";
import { TEMPLATE_VARIABLES, templateDto, templatePreviewDto, type TemplateBody, type TemplateDto, type TemplatePreviewDto } from "@exora/shared";
import { z } from "zod";
import { audit } from "../audit";
import { PRISMA } from "../tokens";
import type { Actor } from "./accounts.service";
import type { templatePreviewBody } from "@exora/shared";

const labelOf = (name: string) => TEMPLATE_VARIABLES.find((v) => v.name === name)?.label ?? name;

interface Row { id: string; name: string; subject: string; bodyHtml: string; bodyText: string; createdAt: Date; updatedAt: Date }

/**
 * Email templates: a subject and a message with `{{variables}}` from a closed list (TEMPLATE_VARIABLES). The list is closed so a typo is
 * caught when the template is saved, not after it has gone to a customer. The message is kept as typed and made safe when it is
 * rendered (sanitizeEmailHtml runs on every render), so what is stored is never what is sent to a mail program.
 */
@Injectable()
export class EmailTemplatesService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}
  private db(orgId: string) { return tenantClient(this.prisma, orgId); }

  static toDto(r: Row): TemplateDto {
    return templateDto.parse({ id: r.id, name: r.name, subject: r.subject, bodyHtml: r.bodyHtml, bodyText: r.bodyText, variables: templateVariables(r.subject, r.bodyHtml, r.bodyText).used, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() });
  }

  /** A template with a name nobody has typed is refused, in words the person can act on. */
  private check(b: TemplateBody) {
    const { unknown } = templateVariables(b.subject, b.bodyHtml, b.bodyText ?? "");
    if (unknown.length) throw new BadRequestException({ message: `We don't recognise ${unknown.map((n) => `{{${n}}}`).join(", ")}. Use the Insert button to add details like the customer's name.`, errors: unknown.map((n) => `{{${n}}}`) });
  }

  async list(a: Actor): Promise<TemplateDto[]> {
    return (await this.db(a.orgId).emailTemplate.findMany({ orderBy: { name: "asc" }, take: 500 })).map(EmailTemplatesService.toDto);
  }
  private async load(a: Actor, id: string): Promise<Row> {
    const r = await this.db(a.orgId).emailTemplate.findUnique({ where: { id } });
    if (!r) throw new NotFoundException("We could not find that template.");
    return r;
  }
  async get(a: Actor, id: string) { return EmailTemplatesService.toDto(await this.load(a, id)); }

  async create(a: Actor, b: TemplateBody): Promise<TemplateDto> {
    this.check(b);
    try {
      const r = await this.db(a.orgId).$transaction(async (tx) => {
        const row = await tx.emailTemplate.create({ data: { orgId: a.orgId, name: b.name, subject: b.subject, bodyHtml: b.bodyHtml, bodyText: b.bodyText?.trim() ? b.bodyText : htmlToText(b.bodyHtml), createdBy: a.userId } as never });
        await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.template_created", entity: "email_template", entityId: row.id, meta: {}, ip: a.ip, userAgent: a.userAgent });
        return row;
      });
      return EmailTemplatesService.toDto(r);
    } catch (e) { return this.duplicate(e); }
  }

  async update(a: Actor, id: string, b: TemplateBody): Promise<TemplateDto> {
    await this.load(a, id);
    this.check(b);
    try {
      const r = await this.db(a.orgId).$transaction(async (tx) => {
        const row = await tx.emailTemplate.update({ where: { id }, data: { name: b.name, subject: b.subject, bodyHtml: b.bodyHtml, bodyText: b.bodyText?.trim() ? b.bodyText : htmlToText(b.bodyHtml) } });
        await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.template_updated", entity: "email_template", entityId: id, meta: {}, ip: a.ip, userAgent: a.userAgent });
        return row;
      });
      return EmailTemplatesService.toDto(r);
    } catch (e) { return this.duplicate(e); }
  }

  /** A copy to start from. Named "Copy of X", then "Copy of X (2)" and so on, so it never collides. */
  async copy(a: Actor, id: string): Promise<TemplateDto> {
    const from = await this.load(a, id), taken = new Set((await this.db(a.orgId).emailTemplate.findMany({ select: { name: true } })).map((t) => t.name));
    const base = `Copy of ${from.name}`.slice(0, 92);
    let name = base, n = 2;
    while (taken.has(name)) name = `${base} (${n++})`;
    return this.create(a, { name, subject: from.subject, bodyHtml: from.bodyHtml, bodyText: from.bodyText });
  }

  /** Emails already sent keep their text; they only forget which template they came from. */
  async remove(a: Actor, id: string): Promise<void> {
    await this.load(a, id);
    // A rule that sends this template would fail every time it ran, so it has to be changed first.
    const rules = await this.db(a.orgId).automation.findMany({ where: { actions: { array_contains: [{ type: "send_email", templateId: id }] } }, select: { name: true }, take: 3 });
    if (rules.length) throw new ConflictException(`The rule "${rules[0]!.name}"${rules.length > 1 ? " and others use" : " uses"} this template. Turn the rule off or choose another template for it first.`);
    await this.db(a.orgId).$transaction(async (tx) => {
      await tx.emailTemplate.delete({ where: { id } });
      await audit(tx as never, { orgId: a.orgId, actorUserId: a.userId, action: "email.template_deleted", entity: "email_template", entityId: id, meta: {}, ip: a.ip, userAgent: a.userAgent });
    });
  }

  /** What the customer would see. Details that have no value yet are shown with an example, and listed, so nobody mistakes the preview for a send. */
  async preview(a: Actor, b: z.infer<typeof templatePreviewBody>): Promise<TemplatePreviewDto> {
    const parts = b.templateId ? await this.load(a, b.templateId) : { subject: b.subject ?? "", bodyHtml: b.bodyHtml ?? "", bodyText: b.bodyText ?? "" };
    const { unknown } = templateVariables(parts.subject, parts.bodyHtml, parts.bodyText);
    if (unknown.length) return templatePreviewDto.parse({ subject: "", html: "", text: "", samples: [], unknown });
    try {
      const out = renderEmail(parts, b.variables, { preview: true });
      return templatePreviewDto.parse({ subject: out.subject, html: out.html, text: out.text, samples: out.samples.map(labelOf), unknown: [] });
    } catch (e) {
      if (e instanceof UnknownVariables || e instanceof MissingVariables) throw new BadRequestException("This template could not be previewed.");
      throw e;
    }
  }

  private duplicate(e: unknown): never {
    if ((e as { code?: string }).code === "P2002") throw new ConflictException("You already have a template with that name. Please choose another.");
    throw e;
  }
}
