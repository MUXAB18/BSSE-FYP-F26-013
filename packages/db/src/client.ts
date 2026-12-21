import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client";

/** One raw client per process. Use it only for system work (worker, outbox relay); requests use tenantClient. */
export function createClient(connectionString = process.env.DATABASE_URL): PrismaClient {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  // The adapter sends dates as UTC wall-clock text, so the session must read them as UTC. Without this, a database
  // server in another time zone (a Pakistan laptop, for one) stores every timestamp hours off, which breaks due-time
  // queries such as "available_at <= now()".
  return new PrismaClient({ adapter: new PrismaPg({ connectionString, options: "-c timezone=UTC" }) });
}
