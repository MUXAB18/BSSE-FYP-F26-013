import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from "@nestjs/common";
import { accountTestBody, bulkEmailBody, draftBody, emailListQuery, ruleBody, rulePatchBody, sendEmailBody, templateBody, templatePreviewBody } from "@exora/shared";
import { z } from "zod";
import { Auth, Requires } from "../auth.guard";
import type { Actor } from "./accounts.service";
import { EmailMessagesService } from "./messages.service";
import { EmailRulesService } from "./rules.service";
import { EmailTemplatesService } from "./templates.service";

const uuid = z.string().uuid();
const retryBody = z.object({ confirm: z.boolean().default(false) }).strict();

/** Writing and following email. Pressing Send only queues a message; the worker sends it, and the message shows what really happened. */
@Controller("v1/email")
export class EmailMessagesController {
  constructor(@Inject(EmailMessagesService) private readonly s: EmailMessagesService) {}
  @Get("messages") @Requires("email.read") list(@Auth() a: Actor, @Query() q: unknown) { return this.s.list(a, emailListQuery.parse(q ?? {})); }
  @Get("messages/:id") @Requires("email.read") get(@Auth() a: Actor, @Param("id") id: string) { return this.s.get(a, uuid.parse(id)); }
  /** Queued, not "sent": 202. */
  @Post("messages") @Requires("email.send") @HttpCode(202) send(@Auth() a: Actor, @Body() b: unknown) { return this.s.send(a, sendEmailBody.parse(b)); }
  @Post("messages/bulk") @Requires("email.send") @HttpCode(202) bulk(@Auth() a: Actor, @Body() b: unknown) { return this.s.bulk(a, bulkEmailBody.parse(b)); }
  @Post("messages/:id/cancel") @Requires("email.send") @HttpCode(200) cancel(@Auth() a: Actor, @Param("id") id: string) { return this.s.cancel(a, uuid.parse(id)); }
  @Post("messages/:id/retry") @Requires("email.send") @HttpCode(202) retry(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.retry(a, uuid.parse(id), retryBody.parse(b ?? {}).confirm); }

  @Post("drafts") @Requires("email.send") @HttpCode(201) saveDraft(@Auth() a: Actor, @Body() b: unknown) { return this.s.saveDraft(a, draftBody.parse(b)); }
  @Put("drafts/:id") @Requires("email.send") updateDraft(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.saveDraft(a, draftBody.parse(b), uuid.parse(id)); }
  @Delete("drafts/:id") @Requires("email.send") @HttpCode(204) async deleteDraft(@Auth() a: Actor, @Param("id") id: string) { await this.s.deleteDraft(a, uuid.parse(id)); }

  /** A real test message to yourself through one account. */
  @Post("accounts/:id/test") @Requires("email.send") @HttpCode(202) test(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.test(a, uuid.parse(id), accountTestBody.parse(b ?? {}).to); }
  @Get("customers") @Requires("email.send") customers(@Auth() a: Actor, @Query("q") q?: string, @Query("id") id?: string) { return this.s.customers(a, z.string().trim().max(100).optional().parse(q), z.string().uuid().optional().parse(id)); }
}

@Controller("v1/email/templates")
export class EmailTemplatesController {
  constructor(@Inject(EmailTemplatesService) private readonly s: EmailTemplatesService) {}
  @Get() @Requires("email.read") list(@Auth() a: Actor) { return this.s.list(a); }
  @Post("preview") @Requires("email.read") @HttpCode(200) preview(@Auth() a: Actor, @Body() b: unknown) { return this.s.preview(a, templatePreviewBody.parse(b)); }
  @Get(":id") @Requires("email.read") get(@Auth() a: Actor, @Param("id") id: string) { return this.s.get(a, uuid.parse(id)); }
  @Post() @Requires("email.templates") @HttpCode(201) create(@Auth() a: Actor, @Body() b: unknown) { return this.s.create(a, templateBody.parse(b)); }
  @Put(":id") @Requires("email.templates") update(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.update(a, uuid.parse(id), templateBody.parse(b)); }
  @Post(":id/duplicate") @Requires("email.templates") @HttpCode(201) duplicate(@Auth() a: Actor, @Param("id") id: string) { return this.s.copy(a, uuid.parse(id)); }
  @Delete(":id") @Requires("email.templates") @HttpCode(204) async remove(@Auth() a: Actor, @Param("id") id: string) { await this.s.remove(a, uuid.parse(id)); }
}

/** "When this happens, send that email": the plain-choices version of an automation, for ordinary users. */
@Controller("v1/email/rules")
export class EmailRulesController {
  constructor(@Inject(EmailRulesService) private readonly s: EmailRulesService) {}
  /** The things a rule can start from, including the ones that are not available yet (so a screen can say "coming soon"). */
  @Get("events") @Requires("email.read") events() { return this.s.events(); }
  @Get() @Requires("email.read") list(@Auth() a: Actor) { return this.s.list(a); }
  @Post() @Requires("email.rules") @HttpCode(201) create(@Auth() a: Actor, @Body() b: unknown) { return this.s.create(a, ruleBody.parse(b)); }
  @Put(":id") @Requires("email.rules") update(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.update(a, uuid.parse(id), ruleBody.parse(b)); }
  @Patch(":id") @Requires("email.rules") setEnabled(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.setEnabled(a, uuid.parse(id), rulePatchBody.parse(b).enabled); }
  @Delete(":id") @Requires("email.rules") @HttpCode(204) async remove(@Auth() a: Actor, @Param("id") id: string) { await this.s.remove(a, uuid.parse(id)); }
}
