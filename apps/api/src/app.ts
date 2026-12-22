import "reflect-metadata";
import { Module, type DynamicModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import type { PrismaClient } from "@exora/db";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { ApprovalRequestsController } from "./approvals.controller";
import { AgentsController } from "./agents.controller";
import { AgentsService } from "./agents.service";
import { ApprovalsService } from "./approvals.service";
import { InvoicesController } from "./invoices.controller";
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
      controllers: [AgentsController, ApprovalRequestsController, RulesController, InvoicesController, HealthController, AuthController, TeamController, ReportsController, ConnectionsController, AutomationsController, HooksController, WebhooksController, TriggersController, WorkflowsController, ExecutionsController, ApprovalsController, OperationsController, TemplatesController, NodeTypesController],
      providers: [
        { provide: PRISMA, useValue: prisma }, { provide: CONFIG, useValue: config }, { provide: FLOW, useValue: flow },
        { provide: APP_FILTER, useClass: ProblemFilter }, { provide: APP_GUARD, useClass: AuthGuard },
        AuthService, InvoicesService, ApprovalsService, AgentsService, RulesService, TeamService, ReportsService, ConnectionsService, AutomationsService, TriggersService, WorkflowsService, ExecutionsService, OperationsService,
      ],
    };
  }
}

export async function createApp(prisma: PrismaClient, config: ApiConfig): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(prisma, config, config.flow ?? (await loadRegistries())), new FastifyAdapter({ bodyLimit: 1_000_000 }), { logger: ["error", "warn"], rawBody: true });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}
