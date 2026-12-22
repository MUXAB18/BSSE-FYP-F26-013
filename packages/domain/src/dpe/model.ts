/**
 * The world the Delivery Promise Engine reasons about. Pure data, no I/O.
 * Counts are in pieces. Time is in working-day numbers (see calendar.ts).
 */

/** How fast a workshop really runs a stage, as a multiple of its declared capacity: factor = exp(mu + sigma * N(0,1)). */
export interface SpeedModel { mu: number; sigma: number }

export interface Workshop {
  id: string;
  /** Declared pieces per day, per stage the workshop can do. */
  capacity: Record<string, number>;
  /** What we believe about its real speed. Missing stage = no information yet (see COLD_START). */
  speed: Record<string, SpeedModel>;
  /** Day-to-day wobble in the output (log scale). */
  dailySigma: number;
  /** Chance that a day produces nothing (power cut, no staff, a holiday nobody told us about). */
  downProb: number;
}

export interface World {
  workshops: Workshop[];
  /** Median working days lost handing a lot to a different workshop, and its spread (log scale). */
  handoffMedian: number;
  handoffSigma: number;
}

export interface OrderSpec {
  id: string;
  exporterId: string;
  qty: number;
  /** Stages in order, for example ["cut", "stitch", "print", "pack"]. */
  stages: string[];
  /** Which workshop does each stage. */
  plan: Record<string, string>;
  /** First working day on which work may happen. */
  startDay: number;
  /** Pieces already finished in each stage as of `now`, same order as `stages`. */
  progress?: number[];
}

/** No data yet: assume the workshop runs at its declared capacity, but be very unsure. */
export const COLD_START: SpeedModel = { mu: 0, sigma: 0.4 };

export const speedOf = (w: Workshop, stage: string): SpeedModel => w.speed[stage] ?? COLD_START;

/** Fails fast with a message a person can act on, instead of a silent wrong forecast. */
export function validate(world: World, orders: OrderSpec[]): void {
  const byId = new Map(world.workshops.map((w) => [w.id, w]));
  for (const o of orders) {
    if (!(o.qty > 0)) throw new Error(`Order ${o.id}: quantity must be above zero`);
    if (!o.stages.length) throw new Error(`Order ${o.id}: no stages`);
    if (o.progress && o.progress.length !== o.stages.length) throw new Error(`Order ${o.id}: progress needs one number per stage`);
    for (const s of o.stages) {
      const w = byId.get(o.plan[s] ?? "");
      if (!w) throw new Error(`Order ${o.id}: no workshop planned for "${s}"`);
      if (!(w.capacity[s] > 0)) throw new Error(`Order ${o.id}: workshop ${w.id} cannot do "${s}"`);
    }
  }
}
