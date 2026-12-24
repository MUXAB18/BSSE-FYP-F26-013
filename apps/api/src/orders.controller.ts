import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { createCustomerBody, createOrderBody, orderStatusBody, uuid } from "@exora/shared";
import { Auth, Requires, type AuthContext } from "./auth.guard";
import { OrdersService } from "./orders.service";

type Org = AuthContext & { orgId: string };

/** Orders for the exporter's staff (F-ORD-01..03). Buyers have their own, narrower routes under /v1/buyer. */
@Controller("v1")
export class OrdersController {
  constructor(@Inject(OrdersService) private readonly s: OrdersService) {}

  @Get("company/profile") @Requires("orders.read") profile(@Auth() a: Org) { return this.s.profile(a.orgId); }
  @Get("customers") @Requires("orders.read") customers(@Auth() a: Org) { return this.s.customers(a.orgId); }
  @Post("customers") @Requires("customers.manage") @HttpCode(201) createCustomer(@Auth() a: Org, @Body() b: unknown) { return this.s.createCustomer(a.orgId, createCustomerBody.parse(b)); }
  @Get("orders") @Requires("orders.read") list(@Auth() a: Org) { return this.s.list(a.orgId); }
  @Post("orders") @Requires("orders.write") @HttpCode(201) create(@Auth() a: Org, @Body() b: unknown) { return this.s.create(a.orgId, createOrderBody.parse(b)); }
  @Get("orders/:id") @Requires("orders.read") get(@Auth() a: Org, @Param("id") id: string) { return this.s.get(a.orgId, uuid.parse(id)); }
  @Post("orders/:id/status") @Requires("orders.write") @HttpCode(200) status(@Auth() a: Org, @Param("id") id: string, @Body() b: unknown) { return this.s.setStatus(a.orgId, uuid.parse(id), orderStatusBody.parse(b).status); }
  @Get("files/:id") @Requires("orders.read") file(@Auth() a: Org, @Param("id") id: string) { return this.s.file(a.orgId, uuid.parse(id)); }
}
