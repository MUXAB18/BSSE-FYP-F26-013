import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client";

/** One raw client per process. Use it only for system work (worker, outbox relay); requests use tenantClient. */
export function createClient(connectionString = process.env.DATABASE_URL): PrismaClient {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  // The adapter sends dates as UTC wall-clock text, so the session must read them as UTC. Without this, a database
  // server in another time zone (a Pakistan laptop, for one) stores every timestamp hours off, which breaks due-time
  // queries such as "available_at <= now()".
  // A pooler (Neon's "-pooler" host, PgBouncer) refuses startup options, so there the timezone is left to the server. Neon servers run in UTC;
  // `npm run db:check` warns if a database does not.
  return new PrismaClient({ adapter: new PrismaPg(isPooled(connectionString) ? { connectionString } : { connectionString, options: "-c timezone=UTC" }) });
}

/** True for a connection string that goes through a connection pooler: a Neon "-pooler" host, or pgbouncer=true. */
export function isPooled(connectionString: string): boolean {
  try { const u = new URL(connectionString); return /-pooler\./.test(u.hostname) || u.searchParams.get("pgbouncer") === "true"; } catch { return false; }
}
