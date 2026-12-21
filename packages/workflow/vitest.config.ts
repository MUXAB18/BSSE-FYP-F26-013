import { defineConfig } from "vitest/config";

// Several test files share one Postgres test database and each one empties it first, so they must not run at the same time.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 30_000 } });
