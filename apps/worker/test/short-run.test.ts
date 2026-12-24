import { createClient, markCrashedWorkers } from "@exora/db";
import { resetDb, TEST_DATABASE_URL } from "@exora/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordShortRun, SHORT_RUN_ID } from "../src/short-run";

describe("short runs", () => {
  const prisma = createClient(TEST_DATABASE_URL);
  beforeAll(() => resetDb(prisma));
  afterAll(() => prisma.$disconnect());

  it("keeps one row holding the latest run, which is never treated as a crashed worker", async () => {
    await recordShortRun(prisma, { startedAt: new Date(), jobs: 3, succeeded: 2, failed: 1, kinds: ["run_node"], error: "jobs: boom" });
    await recordShortRun(prisma, { startedAt: new Date(), jobs: 1, succeeded: 1, failed: 0, kinds: ["run_node"] });
    expect(await markCrashedWorkers(prisma, 0)).toEqual([]);
    const rows = await prisma.automationWorker.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: SHORT_RUN_ID, status: "STOPPED", lastError: null });
    expect([Number(rows[0]!.claimedTotal), Number(rows[0]!.failedTotal)]).toEqual([1, 0]);
  });
});
