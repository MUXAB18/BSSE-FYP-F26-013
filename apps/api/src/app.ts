import "reflect-metadata";
import { Module, type DynamicModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import type { PrismaClient } from "@exora/db";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { installHardening } from "./hardening";
import { HealthReportController } from "./health";
import { HealthService } from "./health.service";
import { AnalyticsController } from "./analytics.controller";
import { AnalyticsService } from "./analytics.service";
import { ApprovalRequestsController } from "./approvals.controller";
import { AgentsController } from "./agents.controller";
import { AgentsService } from "./agents.service";
import { DeliveryPromiseController } from "./delivery-promise.controller";
import { DeliveryPromiseService } from "./delivery-promise.service";
import { ApprovalsService } from "./approvals.service";
import { InvoicesController } from "./invoices.controller";
import { MobileController } from "./mobile.controller";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { AutomationStampController, AutomationStampService } from "./automation-stamp";
import { MobileService } from "./mobile.service";
import { MobileViewsService } from "./mobile-views.service";
import { RulesController } from "./rules.controller";
import { RulesService } from "./rules.service";
import { InvoicesService } from "./invoices.service";
import { ApprovalsController, ExecutionsController, NodeTypesController, OperationsController, TemplatesController, WorkflowsController } from "./flow.controllers";
import { ExecutionsService } from "./executions.service";
import { OperationsService } from "./operations.service";
import { WorkflowsService } from "./workflows.service";
import { loadRegistries } from "@exora/workflow";
import { AuthController, AutomationsController, ConnectionsController, HealthController, HooksController, ReportsController, TeamController, TriggersController, WebhooksController } from "./controllers";
import { AutomationsService } from "./automations.service";
import { ConnectionsService } from "./connections.service";
import { EmailAccountsController } from "./email/accounts.controller";
import { EmailAccountsService } from "./email/accounts.service";
import { EmailLiveService } from "./email/live.service";
import { EmailMessagesController, EmailRulesController, EmailTemplatesController } from "./email/messages.controller";
import { EmailRulesService } from "./email/rules.service";
import { EmailMessagesService } from "./email/messages.service";
import { EmailTemplatesService } from "./email/templates.service";
import { ProblemFilter } from "./problem";
import { ReportsService } from "./reports.service";
import { TeamService } from "./team.service";
import { TriggersService } from "./triggers.service";
import { CONFIG, FLOW, PRISMA, type ApiConfig } from "./tokens";

@Module({})
class AppModule {
  static forRoot(prisma: PrismaClient, config: ApiConfig, flow: Awaited<ReturnType<typeof loadRegistries>>): DynamicModule {
    if (config.jwtSecret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");
    return {
      module: AppModule,
      controllers: [AutomationStampController, OrdersController, MobileController, HealthReportController, AnalyticsController, DeliveryPromiseController, EmailAccountsController, EmailMessagesController, EmailTemplatesController, EmailRulesController, AgentsController, ApprovalRequestsController, RulesController, InvoicesController, HealthController, AuthController, TeamController, ReportsController, ConnectionsController, AutomationsController, HooksController, WebhooksController, TriggersController, WorkflowsController, ExecutionsController, ApprovalsController, OperationsController, TemplatesController, NodeTypesController],
      providers: [
        { provide: PRISMA, useValue: prisma }, { provide: CONFIG, useValue: config }, { provide: FLOW, useValue: flow },
        { provide: APP_FILTER, useClass: ProblemFilter }, { provide: APP_GUARD, useClass: AuthGuard },
        HealthService, AnalyticsService, DeliveryPromiseService, EmailAccountsService, EmailLiveService, EmailMessagesService, EmailTemplatesService, EmailRulesService, AuthService, InvoicesService, MobileService, MobileViewsService, OrdersService, AutomationStampService, ApprovalsService, AgentsService, RulesService, TeamService, ReportsService, ConnectionsService, AutomationsService, TriggersService, WorkflowsService, ExecutionsService, OperationsService,
      ],
    };
  }
}

export async function createApp(prisma: PrismaClient, config: ApiConfig): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(prisma, config, config.flow ?? (await loadRegistries())), new FastifyAdapter({ bodyLimit: 1_000_000, ...(config.trustProxy ? { trustProxy: true } : {}) }), { logger: ["error", "warn"], rawBody: true });
  // A message with files is larger than any other request, so only the routes that take files may be bigger than the 1 MB default.
  // The limit is 5 files of up to 3 MB in base64, and the service checks the real sizes; this only keeps a huge body from being read at all.
  const bigBodies = new Set(["POST /v1/mobile/sync/push", "POST /v1/email/messages", "POST /v1/email/drafts", "PUT /v1/email/drafts/:id"]);
  app.getHttpAdapter().getInstance().addHook("onRoute", (r) => { for (const m of [r.method].flat()) if (bigBodies.has(`${m} ${r.url}`)) r.bodyLimit = 7_500_000; });
  installHardening(app.getHttpAdapter().getInstance() as never, config.rateLimit ?? null);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}
