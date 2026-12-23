import {
  DPE_CONTRACT, SHARED_LOAD_MIN_EXPORTERS, predictionRequest,
  type Assumption, type PredictionFailed, type PredictionOk, type PredictionRequest, type PredictionResult,
} from "@exora/shared";
import { type Calendar, dateOf, dayOf } from "./calendar";
import { canonical, sha256 } from "./hash";
import { type OrderSpec, type SpeedModel, type Workshop, type World } from "./model";
import { type Background, type Distribution, simulateAll } from "./simulate";

/**
 * The Delivery Promise Engine behind its service contract (packages/shared/src/delivery-promise.ts).
 *
 * `predictDelivery` takes a request (any shape; it is validated), maps it onto the simulator's world, runs the Monte Carlo and
 * returns a probability distribution for the day the order is ready to ship, with the assumptions it had to make and a fingerprint of
 * everything it used. It is pure: the same request and the same clock reading give the same answer, bit for bit, because the random
 * seed is part of the request (or derived from it). It never throws: bad input and missing data come back as a typed failure, so a
 * workflow can route on it instead of crashing.
 *
 * The algorithm is the engine's own (simulate.ts): per workshop-stage a persistent speed factor drawn from what we believe about it,
 * a daily wobble, days when nothing happens, orders at the same workshop sharing its day (so other work slows this one), pieces
 * flowing stage to stage with a handoff delay, and orders not yet booked arriving. Nothing here replaces it with a rule or a model.
 */
export const ENGINE_VERSION = "1.0.0";
export const MODEL_VERSION = `exora-dpe/${ENGINE_VERSION}`;
export const ENGINE_METHOD = "monte-carlo, processor sharing, learned speed per workshop-stage";

const DAY = 86_400_000;
const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
/** Most outside orders we model at one workshop-stage. More only changes the share each gets, and the cost grows with them. */
const MAX_EXTERNAL = 60;
const DEFAULT_DAILY = 0.3, DEFAULT_DOWN = 0.05;

const fail = (now: Date, kind: PredictionFailed["failure"]["kind"], message: string, req?: Partial<PredictionRequest> | null, assumptions: Assumption[] = []): PredictionFailed => ({
  status: "failed", contract: DPE_CONTRACT, modelVersion: MODEL_VERSION, predictedAt: now.toISOString(),
  ...(req?.asOf && /^\d{4}-\d{2}-\d{2}$/.test(req.asOf) ? { asOf: req.asOf } : {}),
  ...(req?.scope ? { order: { ref: req.scope.orderRef.slice(0, 64), code: req.scope.orderCode.slice(0, 40) } } : {}),
  failure: { kind, message: message.slice(0, 500) }, assumptions,
});

/** The completion days the curve is drawn at: from the earliest simulated finish to about the 99.5th percentile, at most ~60 points. */
function curveDays(dist: Distribution, now: number, horizon: number, lag: number): number[] {
  const lo = dist.sorted[0]!, finite = dist.sorted.filter((d) => d < dist.censoredAt);
  const hi = finite.length ? finite[Math.min(finite.length - 1, Math.floor(0.995 * dist.sorted.length))]! : now + horizon;
  const span = Math.max(1, hi - lo), step = Math.max(1, Math.ceil(span / 60));
  const days = new Set<number>();
  for (let d = lo; d <= hi; d += step) days.add(d);
  days.add(hi);
  return [...days].filter((d) => d >= now + 1 - lag).sort((a, b) => a - b);
}

export function predictDelivery(input: unknown, now: Date = new Date()): PredictionResult {
  const parsed = predictionRequest.safeParse(input);
  if (!parsed.success) {
    const why = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; ");
    const raw = (input && typeof input === "object" ? input : null) as { asOf?: unknown; scope?: { orderRef?: unknown; orderCode?: unknown } } | null;
    const ok = raw && typeof raw.asOf === "string" && raw.scope && typeof raw.scope.orderRef === "string" && typeof raw.scope.orderCode === "string";
    return fail(now, "invalid_input", `The prediction request is not valid. ${why}`, ok ? ({ asOf: raw!.asOf as string, scope: { orderRef: raw!.scope!.orderRef as string, orderCode: raw!.scope!.orderCode as string } } as never) : null);
  }
  const req = parsed.data;
  const assumptions: Assumption[] = [];
  const note = (severity: Assumption["severity"], code: string, message: string) => assumptions.push({ code, severity, message });

  try {
    // ---- the calendar: today is a day still to work, so "now" is the end of yesterday ------------------------------------------
    const cal: Calendar = { origin: shift(req.asOf, -10), holidays: new Set(req.options.holidays) };
    const nowDay = dayOf(cal, shift(req.asOf, -1));
    const lag = req.options.shipLagDays;
    note("info", "today_unfinished", "Today is counted as a day still to work: the data is read as it stood at the end of the previous day.");
    note("info", "calendar", `Sundays are off${req.options.holidays.length ? ` and ${req.options.holidays.length} listed holiday(s)` : "; no holidays are listed, so none are assumed"}.`);
    note("info", "ship_lag", lag ? `Goods are assumed to leave ${lag} working day(s) after the last stage finishes.` : "Goods are assumed to leave on the day the last stage finishes.");

    // ---- workshops ---------------------------------------------------------------------------------------------------------------
    const cold: SpeedModel = req.uncertainty.coldStart;
    const trusted = (w: PredictionRequest["workshops"][number], s: string) => !!w.speed[s] && (w.speedDays[s] ?? 0) >= req.uncertainty.minTrustedDays;
    const workshops: Workshop[] = req.workshops.map((w) => ({
      id: w.ref, capacity: { ...w.capacity },
      speed: Object.fromEntries(Object.keys(w.capacity).map((s) => [s, trusted(w, s) ? w.speed[s]! : cold])),
      dailySigma: w.dailySigma ?? DEFAULT_DAILY, downProb: w.downProb ?? DEFAULT_DOWN,
    }));
    const world: World = { workshops, handoffMedian: req.uncertainty.handoffMedianDays, handoffSigma: req.uncertainty.handoffSigma };
    const byRef = new Map(req.workshops.map((w) => [w.ref, w]));

    // ---- the order itself: one chain of stages per line, and the order is ready when every line is -------------------------------------------
    const startOf = (d: string | null) => Math.max(nowDay + 1, d ? dayOf(cal, d) : 0);
    const scopeSpecs: OrderSpec[] = [];
    for (const [li, line] of req.scope.lines.entries()) {
      const codes = line.stages.map((x) => x.code), where = req.scope.lines.length > 1 ? ` (line ${li + 1})` : "";
      if (new Set(codes).size !== codes.length) return fail(now, "invalid_input", `Two stages of this order${where} have the same code, so the engine cannot tell them apart.`, req, assumptions);
      for (const st of line.stages) {
        const w = byRef.get(st.workshopRef);
        if (!w) return fail(now, "insufficient_data", `Stage "${st.code}"${where} is planned at a workshop that is not in the request.`, req, assumptions);
        if (!(w.capacity[st.code]! > 0)) return fail(now, "insufficient_data", `No capacity is on record for stage "${st.code}"${where} at the workshop that does it. Record a daily capacity for it, or assign a workshop that has one.`, req, assumptions);
      }
      scopeSpecs.push({
        id: `${req.scope.orderRef}#${li}`, exporterId: "self", qty: line.quantity, stages: codes, plan: Object.fromEntries(line.stages.map((x) => [x.code, x.workshopRef])),
        startDay: startOf(req.scope.startDate), progress: line.stages.map((x) => Math.min(x.completedQty, line.quantity)),
      });
    }
    if (scopeSpecs.every((sp) => sp.progress!.every((p) => p >= sp.qty))) note("info", "already_complete", "Every stage already shows the full quantity done.");
    if (scopeSpecs.length > 1) note("info", "multi_line", `The order has ${scopeSpecs.length} lines; it is ready when the last of them is, and lines that share a workshop slow each other down.`);
    for (const n of req.notes) assumptions.push(n);

    // ---- data coverage on this order's stages ------------------------------------------------------------------------------------------
    const scopeStages = req.scope.lines.flatMap((l) => l.stages);
    let measured = 0, measuredDays = 0;
    const seenWarn = new Set<string>();
    for (const st of scopeStages) {
      const w = byRef.get(st.workshopRef)!;
      if (trusted(w, st.code)) { measured++; measuredDays += w.speedDays[st.code] ?? 0; }
      else if (!seenWarn.has(`s:${st.workshopRef}:${st.code}`)) { seenWarn.add(`s:${st.workshopRef}:${st.code}`); note("warning", "speed_unmeasured", `Stage "${st.code}" has ${w.speedDays[st.code] ?? 0} recorded working day(s) (at least ${req.uncertainty.minTrustedDays} are needed): it is assumed to run at its declared capacity, with wide uncertainty (about ±${Math.round(cold.sigma * 100)}%).`); }
      if (w.kind === "unassigned" && !seenWarn.has(`u:${st.workshopRef}:${st.code}`)) { seenWarn.add(`u:${st.workshopRef}:${st.code}`); note("warning", "no_workshop_assigned", `Stage "${st.code}" has nobody assigned yet: its capacity is the planned rate from the order template.`); }
    }

    // ---- the exporter's own other orders, competing for the same workshops --------------------------------------------------------------
    const used = new Set<string>(scopeStages.map((x) => `${x.workshopRef}\u0000${x.code}`));
    const own: OrderSpec[] = [];
    let skipped = 0;
    for (const o of req.workload.own) {
      const cs = o.stages.map((s) => s.code), okStages = new Set(cs).size === cs.length && o.stages.every((s) => (byRef.get(s.workshopRef)?.capacity[s.code] ?? 0) > 0);
      if (o.ref === req.scope.orderRef || o.ref.startsWith(`${req.scope.orderRef}#`)) continue;      // the order itself, not a competitor
      if (!okStages) { skipped++; continue; }
      own.push({ id: o.ref, exporterId: "self", qty: o.quantity, stages: cs, plan: Object.fromEntries(o.stages.map((s) => [s.code, s.workshopRef])), startDay: startOf(o.startDate), progress: o.stages.map((s) => Math.min(s.completedQty, o.quantity)) });
      for (const s of o.stages) used.add(`${s.workshopRef}\u0000${s.code}`);
    }
    if (skipped) note("warning", "own_order_skipped", `${skipped} of the exporter's other open order(s) were left out because their stages or capacity are incomplete, so this forecast may be a little optimistic.`);
    if (own.length) note("info", "own_orders", `${own.length} other open order(s) of this exporter share these workshops and are modelled.`);

    // ---- other exporters' load, anonymous totals only ------------------------------------------------------------------------------------
    const external: OrderSpec[] = [];
    let sharedUsed = 0;
    for (const l of req.workload.shared) {
      if (!used.has(`${l.workshopRef}\u0000${l.stage}`) || !((byRef.get(l.workshopRef)?.capacity[l.stage] ?? 0) > 0)) continue;
      const n = Math.min(l.orders, MAX_EXTERNAL), qty = Math.max(1, Math.round(l.pieces / n));
      for (let i = 0; i < n; i++) external.push({ id: `ext:${l.workshopRef}:${l.stage}:${i}`, exporterId: "external", qty, stages: [l.stage], plan: { [l.stage]: l.workshopRef }, startDay: nowDay + 1 });
      sharedUsed++;
      if (l.orders > MAX_EXTERNAL) note("info", "shared_capped", `Other exporters' queue at one shared workshop is modelled as ${MAX_EXTERNAL} orders at most.`);
    }
    const sharedWorkshops = scopeStages.filter((x) => byRef.get(x.workshopRef)?.shared);
    if (sharedWorkshops.length && !sharedUsed) note("warning", "no_shared_load", `${sharedWorkshops.length === 1 ? "A stage is" : `${sharedWorkshops.length} stages are`} done at a workshop that other exporters also use, but their combined queue is not available (too few exporters report it, or none do). The forecast may be optimistic.`);
    else if (sharedUsed) note("info", "shared_load", `Other exporters' combined queue is included for ${sharedUsed} workshop stage(s), as anonymous totals.`);
    if (req.workload.sharedWithheld) note("info", "shared_withheld", `${req.workload.sharedWithheld} shared figure(s) were held back by the privacy rule (too few exporters behind them).`);

    // ---- orders not yet booked -------------------------------------------------------------------------------------------------------
    let background: Background | undefined;
    const bg = req.workload.background;
    if (bg && bg.ratePerDay > 0) {
      const shapes = bg.shapes.filter((sh) => sh.stages.every((s) => (byRef.get(s.workshopRef)?.capacity[s.code] ?? 0) > 0) && new Set(sh.stages.map((s) => s.code)).size === sh.stages.length)
        .map((sh) => ({ qty: sh.quantity, stages: sh.stages.map((s) => s.code), plan: Object.fromEntries(sh.stages.map((s) => [s.code, s.workshopRef])) }));
      if (shapes.length) background = { rate: bg.ratePerDay, shapes, from: Math.max(nowDay, bg.from ? dayOf(cal, bg.from) : nowDay) };
    }
    if (background) note("info", "background", "New orders of this exporter that are not booked yet are expected at about the recent rate and modelled.");
    else note("warning", "no_background", "No recent order history was available, so orders that are not booked yet are not modelled. The forecast may be optimistic.");

    // ---- run the engine ----------------------------------------------------------------------------------------------------------------------
    const requestHash = sha256(canonical(req));
    const seed = req.options.seed ?? (parseInt(requestHash.slice(0, 8), 16) >>> 0);
    const orders = [...scopeSpecs, ...own, ...external];
    const dist = simulateAll(world, orders, scopeSpecs.map((sp) => sp.id), { now: nowDay, samples: req.options.samples, seed, horizon: req.options.horizonDays, background });

    // ---- read the answer -----------------------------------------------------------------------------------------------------------------------
    const dateAt = (completionDay: number) => dateOf(cal, completionDay + lag);
    const qdate = (q: number) => { const d = dist.quantile(q); return Number.isFinite(d) ? dateAt(d) : null; };
    const horizonEnd = nowDay + req.options.horizonDays;
    const beyond = 1 - dist.cdf(horizonEnd);
    const curve = curveDays(dist, nowDay, req.options.horizonDays, lag).map((d) => ({ date: dateAt(d), p: dist.cdf(d) }));
    // The promised and requested dates are always on the curve, so the comparison reads them exactly. A date is read as "ready by the end of
    // that calendar day": a Sunday counts the working days before it.
    for (const iso of [req.scope.promisedShipDate, req.scope.requestedShipDate]) {
      if (iso && !curve.some((c) => c.date === iso)) curve.push({ date: iso, p: dist.cdf(dayOf(cal, iso) - lag) });
    }
    curve.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const uniq = curve.filter((c, i) => i === 0 || c.date !== curve[i - 1]!.date);
    const mean = dist.sorted.every((d) => d < dist.censoredAt) ? dateAt(Math.round(dist.mean())) : null;
    if (beyond > 0.05) note("warning", "horizon", `About ${Math.round(beyond * 100)}% of the simulated futures did not finish within ${req.options.horizonDays} working days; the later dates are not given.`);

    const result: PredictionOk = {
      status: "ok", contract: DPE_CONTRACT, modelVersion: MODEL_VERSION, predictedAt: now.toISOString(), asOf: req.asOf,
      order: { ref: req.scope.orderRef, code: req.scope.orderCode },
      commitment: { promisedShipDate: req.scope.promisedShipDate, requestedShipDate: req.scope.requestedShipDate },
      distribution: {
        samples: req.options.samples, horizonDays: req.options.horizonDays,
        quantiles: [...new Set(req.options.levels)].sort((a, b) => a - b).map((level) => ({ level, date: qdate(level) })),
        curve: uniq, meanDate: mean, probabilityBeyondHorizon: Math.max(0, Math.min(1, beyond)),
      },
      assumptions,
      provenance: {
        requestHash, seed, samples: req.options.samples, horizonDays: req.options.horizonDays,
        engine: { name: "exora-dpe", version: ENGINE_VERSION, method: ENGINE_METHOD },
        trigger: { kind: req.trigger.kind, ...(req.trigger.eventId ? { eventId: req.trigger.eventId } : {}) },
        coverage: {
          stages: scopeStages.length, stagesWithCapacity: scopeStages.length, stagesMeasured: measured, stagesColdStart: scopeStages.length - measured, measuredDays,
          ownOrdersCompeting: own.length, sharedStagesUsed: sharedUsed, sharedStagesWithheld: req.workload.sharedWithheld, backgroundUsed: !!background,
        },
        sharedLoad: { minExporters: SHARED_LOAD_MIN_EXPORTERS, released: sharedUsed, withheld: req.workload.sharedWithheld },
      },
    };
    return result;
  } catch (e) {
    return fail(now, "engine_error", e instanceof Error ? e.message : "The engine failed", req, assumptions);
  }
}

// ============================================================================================================ history

/** One line of an order the exporter booked earlier, reduced to what the background needs. */
export interface PlacedLine { bookedOn: string; quantity: number; stages: { code: string; workshopRef: string }[] }

/**
 * Orders not yet booked, estimated from the exporter's own recent bookings: how often a line is booked, and what lines look like.
 * Mirrors the engine's `fitBackground` (a rate over a window, shapes resampled from what was seen), but reads dates, not working-day numbers.
 * It is the exporter's own history only. It cannot know other exporters' future orders; their queue enters through the shared load, not here.
 */
export function backgroundFromHistory(placed: readonly PlacedLine[], asOf: string, windowDays = 90): NonNullable<PredictionRequest["workload"]["background"]> | undefined {
  const since = shift(asOf, -windowDays);
  const recent = placed.filter((p) => p.bookedOn > since && p.bookedOn <= asOf && p.quantity > 0 && p.stages.length > 0).sort((a, b) => (a.bookedOn < b.bookedOn ? -1 : 1)).slice(-150);
  if (!recent.length) return undefined;
  const first = recent[0]!.bookedOn;
  const calendarDays = Math.max(1, Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY) + 1);
  const workingDays = Math.max(10, Math.round((calendarDays * 6) / 7));
  return { ratePerDay: Math.min(50, Math.round((recent.length / workingDays) * 10_000) / 10_000), from: asOf, shapes: recent.map((p) => ({ quantity: p.quantity, stages: p.stages.map((x) => ({ code: x.code, workshopRef: x.workshopRef })) })) };
}
