// Run:  npm run backtest --workspace=@exora/domain      (about a minute)
import { dpe } from "../src/index";

const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
const base = { orders: 14, samples: 100 };
console.log(dpe.report(dpe.backtestMany(seeds, base)));
console.log("\nAblations (shared engine, hit rate at 90% / median bias in days):");
for (const [name, cfg] of [["true speeds, orders booked only", { oracle: true, noBackground: true }], ["true speeds + unbooked orders", { oracle: true }], ["learned speeds, orders booked only", { noBackground: true }], ["learned speeds + unbooked orders (full engine)", {}]] as const) {
  const r = dpe.backtestMany(seeds.slice(0, 6), { ...base, orders: 12, ...cfg }), e = r.results.find((m) => m.method === "engine-shared")!;
  console.log(`  ${name.padEnd(48)} ${(e.hitRate * 100).toFixed(0).padStart(3)}%   bias ${(r.detail.reduce((a, d) => a + (d.p50 - d.actual), 0) / r.detail.length).toFixed(1)} days`);
}
