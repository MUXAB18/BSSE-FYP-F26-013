import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { createInvoiceBody, idempotencyKeySchema, invoiceListQuery, recordReceiptBody, reverseReceiptBody, sendInvoiceBody, uuid } from "@exora/shared";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { InvoicesService } from "./invoices.service";

type Org = AuthContext & { orgId: string; role: NonNullable<AuthContext["role"]> };

/** F-PAY-01. Reading needs payments.read; creating an invoice needs orders.write; sending and money need payments.receipt. */
@Controller("v1")
export class InvoicesController {
  constructor(@Inject(InvoicesService) private readonly s: InvoicesService) {}
  @Get("invoices") @Requires("payments.read") list(@Auth() a: Org, @Query() q: unknown) { return this.s.list(a.orgId, invoiceListQuery.parse(q ?? {})); }
  @Get("invoices/:id") @Requires("payments.read") get(@Auth() a: Org, @Param("id") id: string) { return this.s.get(a.orgId, uuid.parse(id)); }
  @Get("payments/overview") @Requires("payments.read") overview(@Auth() a: Org) { return this.s.overview(a.orgId); }
  @Post("invoices") @Requires("orders.write") create(@Auth() a: Org, @Body() b: unknown) { return this.s.create(a, createInvoiceBody.parse(b)); }
  @Post("invoices/:id/send") @Requires("payments.receipt") @HttpCode(200) send(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { return this.s.send(a, uuid.parse(id), sendInvoiceBody.parse(b ?? {}).reminder); }
  @Post("invoices/:id/receipts") @Requires("payments.receipt") receipt(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown, @Headers("idempotency-key") key?: string) {
    return this.s.recordReceipt(a, uuid.parse(id), recordReceiptBody.parse(b), idempotencyKeySchema.parse(key));
  }
  @Post("invoices/:id/receipts/reverse") @Requires("payments.receipt") @HttpCode(200) reverse(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { return this.s.reverseLastReceipt(a, uuid.parse(id), reverseReceiptBody.parse(b ?? {}).reason); }
}
