import { defineConfig } from "prisma/config";

// Prisma 7 does not read .env itself. Load the repo-level file when it exists.
try { process.loadEnvFile(new URL("../../.env", import.meta.url).pathname); } catch { /* CI sets real env vars */ }

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
