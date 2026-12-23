// Run:  npm run evaluate --workspace=@exora/domain      (a few minutes; every number comes from running it)
// SYNTHETIC worlds only (see src/dpe/evaluate.ts). Real history replaces the generator by passing real taps to the same scoring code.
import { dpe } from "../src/index";

const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
const base = { orders: 14, samples: 100 };
console.log(dpe.evaluationReport(dpe.evaluateMany(seeds, base)));

console.log("\nIncomplete history: the same worlds with only part of the observed working days available to the forecaster");
console.log("  kept  measured-stages  engine-shared: hit   MAE   CRPS   ECE   cov80   |  engine-no-load: MAE   CRPS   ECE");
for (const rate of [1, 0.5, 0.2, 0.05, 0]) {
  const r = dpe.evaluateMany(seeds.slice(0, 5), { ...base, orders: 12, observationRate: rate });
  const s = r.results.find((m) => m.method === "engine-shared")!, n = r.results.find((m) => m.method === "engine-no-load")!;
  console.log(`  ${(rate * 100).toFixed(0).padStart(3)}%  ${(r.coverage.measuredShare * 100).toFixed(0).padStart(6)}%          ${(s.hitRate * 100).toFixed(0).padStart(11)}%  ${s.mae.toFixed(1).padStart(5)}  ${s.crps.toFixed(1).padStart(5)}  ${(s.ece ?? 0).toFixed(2)}  ${((s.coverage80 ?? 0) * 100).toFixed(0).padStart(4)}%   |  ${n.mae.toFixed(1).padStart(14)}  ${n.crps.toFixed(1).padStart(5)}  ${(n.ece ?? 0).toFixed(2)}`);
}
