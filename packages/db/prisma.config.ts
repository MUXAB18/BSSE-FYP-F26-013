import { defineConfig } from "prisma/config";

// Prisma 7 does not read .env itself. Load the repo-level file when it exists.
try { process.loadEnvFile(new URL("../../.env", import.meta.url).pathname); } catch { /* CI sets real env vars */ }

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  // Migrations need a direct connection (they take an advisory lock, which a pooler such as Neon's breaks). DIRECT_URL is that connection;
  // without it DATABASE_URL is used, which is right for a local database. The app itself always uses DATABASE_URL.
  datasource: { url: process.env.DIRECT_URL || process.env.DATABASE_URL || "" },
});
