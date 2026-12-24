// Generates the Prisma client after an install, only where the database tooling was installed.
// Vercel builds the web app from apps/web, which installs that workspace alone: there is no Prisma there, and the web app never opens the database.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const fromDb = createRequire(new URL("../packages/db/package.json", import.meta.url));
try {
  fromDb.resolve("prisma/package.json");
} catch {
  console.log("postinstall: prisma is not installed here, so the database client is not generated");
  process.exit(0);
}
const done = spawnSync("npm", ["run", "db:generate", "--workspace=@exora/db"], { stdio: "inherit", shell: process.platform === "win32" });
process.exit(done.status ?? 1);
