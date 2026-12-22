// npm run db:check: connects the way the app and the migrations will, and says what is wrong in plain words.
// Prints no passwords. Reads DATABASE_URL (the app) and DIRECT_URL (migrations; optional, falls back to DATABASE_URL) from the root .env.
import pg from "pg";

try { process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname); } catch { /* real env */ }

const describe = (raw) => { try { const u = new URL(raw); return { host: u.hostname, db: u.pathname.slice(1), user: decodeURIComponent(u.username), pooled: /-pooler\./.test(u.hostname) || u.searchParams.get("pgbouncer") === "true", neon: u.hostname.endsWith(".neon.tech") }; } catch { return null; } };
let failed = false;
const say = (mark, text) => console.log(`  ${mark} ${text}`);

async function probe(label, raw, { migrations }) {
  console.log(`\n${label}`);
  if (!raw) { say("✗", "not set"); failed = true; return; }
  const d = describe(raw);
  if (!d) { say("✗", "is not a valid connection string (it should start with postgresql://)"); failed = true; return; }
  say("·", `${d.user} @ ${d.host}/${d.db}${d.pooled ? " (pooled)" : " (direct)"}`);
  if (d.neon && !/sslmode=/.test(raw)) say("!", "Neon needs TLS: add ?sslmode=require to the end of the string");
  if (migrations && d.pooled) { say("✗", "migrations cannot run through a pooler. Use Neon's direct string (pooling off) for DIRECT_URL"); failed = true; return; }
  const client = new pg.Client({ connectionString: raw, connectionTimeoutMillis: 15000 });
  try {
    await client.connect();
    const { rows: [r] } = await client.query(`select version() as v, current_setting('TimeZone') as tz,
      (select rolbypassrls from pg_roles where rolname = current_user) as bypass,
      (select rolsuper from pg_roles where rolname = current_user) as super,
      to_regclass('public._prisma_migrations') is not null as has_history`);
    say("✓", `connected: ${r.v.split(" on ")[0]}`);
    const utc = /^(UTC|GMT|Etc\/UTC|Etc\/GMT|Z)$/i.test(r.tz); // GMT has no offset and no daylight saving, so it is the same as UTC
    if (!utc && d.pooled) say("!", `the server time zone is ${r.tz}, not UTC: timestamps will be stored hours off. Run: ALTER DATABASE ${d.db} SET timezone TO 'UTC';`);
    else say("✓", `time zone ${r.tz}${utc ? "" : " (the app asks for UTC itself on this connection)"}`);
    if (r.has_history) {
      const { rows: [m] } = await client.query(`select count(*) filter (where finished_at is not null)::int as done, count(*) filter (where finished_at is null and rolled_back_at is null)::int as stuck from _prisma_migrations`);
      say("✓", `${m.done} migrations applied${m.stuck ? `, ${m.stuck} failed halfway (see docs/ARCHITECTURE.md 9.5)` : ""}`);
    } else {
      const { rows: [t] } = await client.query(`select count(*)::int as n from information_schema.tables where table_schema = 'public'`);
      say(t.n === 0 ? "✓" : "!", t.n === 0 ? "empty database: run npm run db:deploy" : `${t.n} tables but no migration history: see docs/ARCHITECTURE.md 9.5`);
    }
    if (!migrations) say("·", r.super || r.bypass ? "this role bypasses row-level security, so isolation between companies rests on the app's own org filter (see docs/ARCHITECTURE.md 9.5)" : "this role is subject to row-level security");
  } catch (e) {
    failed = true;
    const m = String(e?.message ?? e);
    say("✗", m);
    if (/password authentication failed/i.test(m)) say("→", "the password in the string is wrong or was rotated: copy a fresh string from the Neon dashboard (Connect)");
    else if (/ENOTFOUND|EAI_AGAIN/.test(m)) say("→", "the host name is wrong, or there is no internet connection");
    else if (/timeout|ETIMEDOUT/i.test(m)) say("→", "no answer in 15 seconds: Neon may be waking from idle (try again), or a firewall blocks port 5432");
    else if (/SSL|TLS|no pg_hba/i.test(m)) say("→", "add ?sslmode=require to the connection string");
    else if (/endpoint|project/i.test(m)) say("→", "the endpoint is not in this string: copy the whole string from the Neon dashboard instead of retyping it");
  } finally { await client.end().catch(() => {}); }
}

const app = process.env.DATABASE_URL;
const direct = process.env.DIRECT_URL;
await probe("App connection (DATABASE_URL)", app, { migrations: false });
if (direct && direct !== app) await probe("Migrations connection (DIRECT_URL)", direct, { migrations: true });
else if (describe(app)?.pooled) { console.log("\nMigrations connection (DIRECT_URL)"); say("✗", "not set, but DATABASE_URL is pooled: set DIRECT_URL to Neon's direct string"); failed = true; }
console.log(failed ? "\nNot ready. Fix the lines marked ✗ and run npm run db:check again.\n" : "\nReady.\n");
process.exit(failed ? 1 : 0);
