import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from "@nestjs/common";
import { accountPatchBody, emailOauthProviderSchema, oauthFinishBody, oauthStartBody, smtpAccountBody } from "@exora/shared";
import { z } from "zod";
import { Auth, Requires } from "../auth.guard";
import { EmailAccountsService, type Actor } from "./accounts.service";
import { EmailLiveService } from "./live.service";

const uuid = z.string().uuid();

/**
 * Mailboxes. Email permissions are held by owners and managers and are not administrator-only: sending your own company's
 * email is not the same power as building automations. Secrets never appear in an answer.
 */
@Controller("v1/email")
export class EmailAccountsController {
  constructor(@Inject(EmailAccountsService) private readonly s: EmailAccountsService, @Inject(EmailLiveService) private readonly live: EmailLiveService) {}
  /** A one-minute ticket for the live WebSocket (see live.service.ts). */
  @Post("live/ticket") @Requires("email.read") @HttpCode(200) liveTicket(@Auth() a: Actor) { return this.live.ticket(a); }
  /** Which sign-in providers this server is set up for. */
  @Get("setup") @Requires("email.read") setup() { return this.s.setup(); }
  @Get("accounts") @Requires("email.read") list(@Auth() a: Actor) { return this.s.list(a); }
  /** A small summary for the reconnect banner and the menu badge. */
  @Get("status") @Requires("email.read") status(@Auth() a: Actor) { return this.s.status(a); }
  /** Returns the provider's address to send the browser to, and a nonce to keep in this window: finishing needs it. */
  @Post("accounts/oauth/:provider/start") @Requires("email.accounts") @HttpCode(200)
  start(@Auth() a: Actor, @Param("provider") p: string, @Body() b: unknown) { return this.s.oauthStart(a, emailOauthProviderSchema.parse(p), oauthStartBody.parse(b ?? {}).scope); }
  /** After the provider sent the person back (the console sees `?pending=` on the address). */
  @Post("accounts/oauth/finish") @Requires("email.accounts") @HttpCode(202) finish(@Auth() a: Actor, @Body() b: unknown) { return this.s.oauthFinish(a, oauthFinishBody.parse(b)); }
  /** Advanced: a mail server's host, port and password. Administrator-only (email.manage); ordinary users connect with Google or Microsoft. */
  @Post("accounts/smtp") @Requires("email.manage") @HttpCode(201) smtp(@Auth() a: Actor, @Body() b: unknown) { return this.s.createSmtp(a, smtpAccountBody.parse(b)); }
  @Patch("accounts/:id") @Requires("email.accounts") update(@Auth() a: Actor, @Param("id") id: string, @Body() b: unknown) { return this.s.update(a, uuid.parse(id), accountPatchBody.parse(b)); }
  @Post("accounts/:id/check") @Requires("email.accounts") @HttpCode(202) async check(@Auth() a: Actor, @Param("id") id: string) { await this.s.recheck(a, uuid.parse(id)); return { queued: true }; }
  @Delete("accounts/:id") @Requires("email.accounts") @HttpCode(204) async remove(@Auth() a: Actor, @Param("id") id: string) { await this.s.remove(a, uuid.parse(id)); }
}
