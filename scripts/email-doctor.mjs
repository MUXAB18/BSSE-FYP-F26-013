// npm run email:doctor — checks the settings and services the email feature needs. Reads .env; never prints a secret value.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
try { process.loadEnvFile(new URL("../.env", import.meta.url).pathname); } catch { console.log("! no .env file found (using the shell environment)"); }
const e = process.env;
let bad = 0, warn = 0;
const ok = (m) => console.log(`  ok    ${m}`), no = (m, fix) => { bad++; console.log(`  FIX   ${m}\n        -> ${fix}`); }, wn = (m, fix) => { warn++; console.log(`  note  ${m}\n        -> ${fix}`); };
const has = (k) => !!(e[k] && e[k].trim());

console.log("\nBasics");
if (!has("DATABASE_URL")) no("DATABASE_URL is not set", "see .env.example"); else ok("DATABASE_URL is set");
if (!has("JWT_SECRET")) no("JWT_SECRET is not set", "any long random text"); else ok("JWT_SECRET is set");
if (!has("ENCRYPTION_KEY")) no("ENCRYPTION_KEY is not set", "run: openssl rand -base64 32");
else if (Buffer.from(e.ENCRYPTION_KEY, "base64").length !== 32) no("ENCRYPTION_KEY is not 32 bytes", "run: openssl rand -base64 32 (changing it later disconnects every mailbox)");
else ok("ENCRYPTION_KEY is a valid 32-byte key");
if (e.PROVIDERS !== "fake") no("PROVIDERS must be fake (the worker refuses to start otherwise)", "set PROVIDERS=fake");
const web = e.WEB_BASE_URL ?? "http://localhost:3000", api = `http://127.0.0.1:${e.API_PORT || 4000}`;
ok(`web address people return to: ${web}`);

console.log("\nSign-in mode");
const live = e.OAUTH_MODE === "live";
if (!live) wn(`OAUTH_MODE is "${e.OAUTH_MODE ?? "unset"}": sign-ins are made up and nothing real can connect`, "set OAUTH_MODE=live for real Google/Microsoft accounts");
else ok("OAUTH_MODE=live");
if (e.CONNECTORS !== "live") wn(`CONNECTORS is "${e.CONNECTORS ?? "unset"}": the worker records sends but does not really send`, "set CONNECTORS=live for real mail (it also makes automations send real WhatsApp/Telegram messages)");
else ok("CONNECTORS=live");

const redirect = e.OAUTH_REDIRECT_URI || `${api.replace("127.0.0.1", "localhost")}/v1/connections/oauth/callback`;
console.log(`\nRedirect address (must match what you registered, character for character)\n  ${e.GOOGLE_REDIRECT_URI || redirect}  (Google)\n  ${e.MICROSOFT_REDIRECT_URI || redirect}  (Microsoft)`);

console.log("\nGoogle (Gmail)");
if (!has("GOOGLE_CLIENT_ID") && !has("GOOGLE_CLIENT_SECRET")) wn("Google is not set up", "set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (docs/EMAIL_INTEGRATION.md section 10)");
else {
  if (!/^\d+-[\w-]+\.apps\.googleusercontent\.com$/.test(e.GOOGLE_CLIENT_ID ?? "")) no("GOOGLE_CLIENT_ID does not look like a Google client id", "it ends with .apps.googleusercontent.com; copy it again from Credentials");
  else ok("GOOGLE_CLIENT_ID looks right");
  if (!has("GOOGLE_CLIENT_SECRET")) no("GOOGLE_CLIENT_SECRET is missing", "copy it from the same OAuth client (the API and the worker both need it)");
  else if (/\s/.test(e.GOOGLE_CLIENT_SECRET.trim()) ) no("GOOGLE_CLIENT_SECRET contains a space", "remove stray spaces or quotes"); else ok("GOOGLE_CLIENT_SECRET is set");
}

console.log("\nMicrosoft (Outlook)");
if (!has("MICROSOFT_CLIENT_ID") && !has("MICROSOFT_CLIENT_SECRET")) wn("Microsoft is not set up", "set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET (the secret's Value, not its ID)");
else {
  if (!/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(e.MICROSOFT_CLIENT_ID ?? "")) no("MICROSOFT_CLIENT_ID is not a GUID", "use the Application (client) ID from the app registration");
  else ok("MICROSOFT_CLIENT_ID looks right");
  if (!has("MICROSOFT_CLIENT_SECRET")) no("MICROSOFT_CLIENT_SECRET is missing", "create a client secret and copy its Value");
  else if (/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(e.MICROSOFT_CLIENT_SECRET.trim())) no("MICROSOFT_CLIENT_SECRET looks like a secret ID", "Azure shows an ID and a Value; use the Value");
  else ok("MICROSOFT_CLIENT_SECRET is set");
}

console.log("\nRunning services");
try { const r = await fetch(`${api}/v1/health`, { signal: AbortSignal.timeout(3000) }); r.ok ? ok(`API answers at ${api}`) : no(`API answered ${r.status}`, "look at the API terminal"); }
catch { no(`API is not reachable at ${api}`, "run: npm run dev:api"); }
try { await fetch(web, { signal: AbortSignal.timeout(4000), redirect: "manual" }); ok(`web app answers at ${web}`); }
catch { no(`nothing answers at ${web}`, "run: npm run dev:web, or set WEB_BASE_URL to the port it really uses"); }

console.log("\nDatabase and worker");
try {
  const pg = require("pg"); const c = new pg.Client({ connectionString: e.DIRECT_URL || e.DATABASE_URL }); await c.connect();
  const t = await c.query("select to_regclass('public.email_messages') t, (select count(*) from information_schema.columns where table_name='connections' and column_name='owner_user_id')::int col");
  if (!t.rows[0].t || !t.rows[0].col) no("the email migration is not applied", "run: npm run db:deploy");
  else {
    ok("email tables are in the database");
    const w = await c.query("select topic, count(*)::int n, extract(epoch from now()-min(created_at))::int age from outbox where published_at is null group by 1");
    const stuck = w.rows.filter((r) => r.age > 90);
    stuck.length ? no(`jobs are waiting and nothing is picking them up (${stuck.map((r) => `${r.topic} x${r.n}`).join(", ")})`, "run: npm run dev:worker (not dev:flow-worker)") : ok("no jobs stuck in the queue (a running worker clears them within seconds)");
    const q = await c.query("select count(*)::int n from email_messages where status in ('queued','sending') and coalesce(next_attempt_at, created_at) < now() - interval '2 minutes'");
    q.rows[0].n ? no(`${q.rows[0].n} email(s) are overdue to send`, "the worker is not running or cannot reach the provider; run: npm run dev:worker") : ok("no overdue emails");
  }
  await c.end();
} catch (x) { no(`could not read the database (${String(x.message).slice(0, 80)})`, "check DATABASE_URL / DIRECT_URL"); }

console.log(`\n${bad ? `${bad} thing(s) to fix` : "Nothing to fix"}${warn ? `, ${warn} note(s)` : ""}.\n`);
process.exit(bad ? 1 : 0);
