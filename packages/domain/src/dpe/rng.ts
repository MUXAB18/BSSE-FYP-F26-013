/** Seeded random numbers, so a forecast with the same seed gives the same answer (tests, audits, backtests). */
export type Rand = () => number;

/** mulberry32: small, fast, good enough for Monte Carlo. */
export function mulberry32(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal by Box-Muller. Always uses exactly two uniforms, so draw counts stay predictable. */
export function normal(r: Rand): number {
  let u = r();
  if (u < 1e-12) u = 1e-12;
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** A different, well-mixed seed for each sample, so samples are independent but reproducible. */
export const sampleSeed = (seed: number, i: number) => (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(i + 1, 0xc2b2ae35)) >>> 0;
