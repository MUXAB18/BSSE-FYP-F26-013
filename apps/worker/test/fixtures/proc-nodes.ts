import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { NO_RETRY, t, type DefinitionRegistry, type ImplementationRegistry } from "@exora/workflow";

/**
 * A node type for the real-process tests. On its first run it records a marker file and then sleeps (so a test can kill the
 * worker while the step is running). When the marker already exists (a second delivery after a crash) it finishes at once.
 * It is idempotent by construction: running it twice gives the same output.
 */
const config = z.object({ sleepMs: z.number().int().default(0) }).strict();
export default function register(defs: DefinitionRegistry, impls: ImplementationRegistry) {
  defs.register({
    type: "proc.slow", version: 1, compatibleFrom: 1, name: "Slow step", category: "processing", description: "Test node: sleeps on its first run.", sideEffect: "none",
    input: t.object({ n: t.req(t.number()) }), output: t.object({ value: t.req(t.number()) }), config, inputs: ["in"], outputs: ["default"],
    timeoutMs: 60_000, retry: NO_RETRY, execution: "handler",
  });
  impls.register({
    type: "proc.slow", version: 1,
    execute: async (ctx, input: { n: number }, cfg: { sleepMs: number }) => {
      const dir = process.env.FLOW_TEST_MARKER_DIR;
      if (dir) {
        mkdirSync(dir, { recursive: true });
        const marker = join(dir, `${ctx.executionId}.${ctx.nodeId}.started`);
        const second = existsSync(marker);
        writeFileSync(marker, String(process.pid));
        if (!second && cfg.sleepMs) await new Promise<void>((r) => setTimeout(r, cfg.sleepMs));
      }
      return { output: { value: input.n + 1 } };
    },
  });
}
