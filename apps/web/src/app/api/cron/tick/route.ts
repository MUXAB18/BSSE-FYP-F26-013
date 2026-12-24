import { timingSafeEqual } from "node:crypto";
import { inProcess } from "@/lib/server/api";

/** The clock for a deployment without long-running workers: a scheduler calls this with "Authorization: Bearer $CRON_SECRET". */
export const maxDuration = 60;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(req.headers.get("authorization") ?? ""), expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || secret.length < 16 || given.length !== expected.length || !timingSafeEqual(given, expected)) return new Response("Unauthorized", { status: 401 });
  if (!inProcess) return Response.json({ skipped: "the workers run as their own processes here" });
  const { tick } = await import("@exora/worker/src/tick");
  const result = await tick({ budgetMs: 40_000, housekeeping: true, log: (m, d) => console.error(m, d) });
  // Error text stays in the server log; the caller only learns how many steps failed.
  return Response.json({ ...result, errors: result.errors.length }, { status: result.errors.length ? 500 : 200, headers: { "cache-control": "no-store" } });
}
