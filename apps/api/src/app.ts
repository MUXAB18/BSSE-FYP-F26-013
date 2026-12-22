import "reflect-metadata";
import { Module, type DynamicModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import type { PrismaClient } from "@exora/db";
import { AuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { AuthController, AutomationsController, ConnectionsController, HealthController, HooksController, ReportsController, TeamController, TriggersController, WebhooksController } from "./controllers";
import { AutomationsService } from "./automations.service";
import { ConnectionsService } from "./connections.service";
import { ProblemFilter } from "./problem";
import { ReportsService } from "./reports.service";
import { TeamService } from "./team.service";
import { TriggersService } from "./triggers.service";
import { CONFIG, PRISMA, type ApiConfig } from "./tokens";

@Module({})
class AppModule {
  static forRoot(prisma: PrismaClient, config: ApiConfig): DynamicModule {
    if (config.jwtSecret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");
    return {
      module: AppModule,
      controllers: [HealthController, AuthController, TeamController, ReportsController, ConnectionsController, AutomationsController, HooksController, WebhooksController, TriggersController],
      providers: [
        { provide: PRISMA, useValue: prisma }, { provide: CONFIG, useValue: config },
        { provide: APP_FILTER, useClass: ProblemFilter }, { provide: APP_GUARD, useClass: AuthGuard },
        AuthService, TeamService, ReportsService, ConnectionsService, AutomationsService, TriggersService,
      ],
    };
  }
}

export async function createApp(prisma: PrismaClient, config: ApiConfig): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule.forRoot(prisma, config), new FastifyAdapter({ bodyLimit: 1_000_000 }), { logger: ["error", "warn"], rawBody: true });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}
