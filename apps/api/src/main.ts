import { createAppFromEnv } from "./from-env";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env in CI and prod */ }
const app = await createAppFromEnv();
const port = Number(process.env.API_PORT ?? 4000);
// Local only unless API_HOST says otherwise. A phone running Expo Go needs API_HOST=0.0.0.0 (development, on a trusted network, with PROVIDERS=fake).
const host = process.env.API_HOST || "127.0.0.1";
await app.listen(port, host);
console.log(`API on http://${host}:${port}/v1`);
