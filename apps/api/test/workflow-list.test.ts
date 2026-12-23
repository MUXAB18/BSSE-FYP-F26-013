import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig } from "./helpers";

/** GET /v1/workflows looks up the last run of every workflow on the page. These hold it to that under a full page and concurrent callers, and keep companies apart. */
let r: Rig;
beforeAll(async () => { r = await startRig(); });
afterAll(() => stopRig(r));
beforeEach(() => reset(r));

async function seed(orgId: string, userId: string, count: number, runs: number) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = randomUUID(), version = randomUUID(); ids.push(id);
    await r.prisma.workflow.create({ data: { id, orgId, name: `wf-${String(i).padStart(3, "0")}`, ownerId: userId } as never });
    await r.prisma.workflowVersion.create({ data: { id: version, orgId, workflowId: id, versionNo: 1 } as never });
    // newest first: run 0 is the latest and it FAILED, every older one COMPLETED; every fourth workflow never ran
    if (i % 4 !== 3) await r.prisma.$executeRaw`INSERT INTO workflow_executions (id, org_id, workflow_id, version_id, status, trigger_kind, idempotency_key, input, created_at, queued_at, started_at, finished_at, error)
      SELECT gen_random_uuid(), ${orgId}::uuid, ${id}::uuid, ${version}::uuid, (CASE WHEN g = 0 THEN 'FAILED' ELSE 'COMPLETED' END)::"ExecutionStatus", 'MANUAL'::"TriggerKind", 'k' || g, '{}'::jsonb,
        now() - g * interval '1 hour', now() - g * interval '1 hour', now() - g * interval '1 hour', now() - g * interval '1 hour', CASE WHEN g = 0 THEN 'boom' END FROM generate_series(0, ${runs - 1}::int) g`;
  }
  return ids;
}

describe("GET /v1/workflows", () => {
  it("answers a full page for many callers at once, with each workflow's newest run", async () => {
    const A = api(r), owner = await A.signup("Olive");
    await seed(owner.orgId, owner.userId, 100, 3);
    const answers = await Promise.all(Array.from({ length: 20 }, () => A.call("GET", "/v1/workflows?limit=100", { token: owner.token, org: owner.orgId })));
    expect(answers.map((a) => a.statusCode)).toEqual(Array(20).fill(200));
    const items = answers[0]!.json().items as { name: string; stats: { runs: number; lastRunStatus: string | null; lastExecutionId: string | null } }[];
    expect(items).toHaveLength(100);
    for (const w of items) {
      const never = Number(w.name.slice(3)) % 4 === 3;
      expect(w.stats, w.name).toMatchObject(never ? { runs: 0, lastRunStatus: null, lastExecutionId: null } : { runs: 3, lastRunStatus: "FAILED" });
    }
  }, 60_000);

  it("never reads another company's runs", async () => {
    const A = api(r), a = await A.signup("Olive"), b = await A.signup("Bruno");
    await seed(a.orgId, a.userId, 2, 2); await seed(b.orgId, b.userId, 1, 5);
    const list = (await A.call("GET", "/v1/workflows", { token: a.token, org: a.orgId })).json().items as { stats: { runs: number } }[];
    expect(list).toHaveLength(2);
    expect(list.map((w) => w.stats.runs)).toEqual([2, 2]);
  });
});
