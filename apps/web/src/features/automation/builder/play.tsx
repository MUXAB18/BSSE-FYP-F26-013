"use client";

import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from "@xyflow/react";
import { Pause, Play, RotateCcw, SkipBack, SkipForward, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button, Modal } from "@/components/ui";
import type { PreviewOk } from "@/lib/automation/types";
import { caption, isFinished, type EdgePhase, type Pos } from "./play-model";

/** What the canvas edge needs while a play is on. */
export interface PlayEdgeData extends Record<string, unknown> { phase: EdgePhase; chip?: string; label?: string; ms: number }

/** A dot that rides the connection once, from the step that produced the data to the step that receives it. */
function Packet({ path, ms }: { path: string; ms: number }) {
  const line = useRef<SVGPathElement>(null), dot = useRef<SVGCircleElement>(null);
  useLayoutEffect(() => {
    const p = line.current, c = dot.current; if (!p || !c) return;
    const len = p.getTotalLength(), put = (k: number) => { const pt = p.getPointAtLength(k * len); c.setAttribute("cx", String(pt.x)); c.setAttribute("cy", String(pt.y)); };
    put(0);
    let raf = 0, t0 = 0;
    const tick = (t: number) => { t0 ||= t; const k = Math.min(1, (t - t0) / Math.max(ms, 1)); put(k); if (k < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [path, ms]);
  return <><path ref={line} d={path} fill="none" stroke="none" /><circle ref={dot} r={6.5} fill="var(--color-info)" stroke="var(--surface-solid)" strokeWidth={2} /></>;
}

/** The connection while a play is on: green once data has gone along it, faint and dashed when the data went the other way, a travelling dot in between. */
export function PlayEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, selected, data }: EdgeProps) {
  const d = data as PlayEdgeData | undefined, phase = d?.phase ?? "waiting";
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const style = phase === "dead" ? { stroke: "var(--field)", strokeDasharray: "5 5", strokeWidth: 1.5, opacity: 0.55 }
    : phase === "done" ? { stroke: "var(--color-ok)", strokeWidth: 3 }
    : phase === "travel" ? { stroke: "var(--color-info)", strokeWidth: 3 }
    : { strokeWidth: selected ? 2 : 1.5, opacity: 0.6 };
  const text = phase === "done" || phase === "travel" ? d?.chip : phase === "waiting" ? d?.label : undefined;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
      {phase === "travel" && <Packet key={path} path={path} ms={d?.ms ?? 700} />}
      {text && (
        <EdgeLabelRenderer>
          <div className={`nodrag nopan pointer-events-none absolute max-w-[180px] truncate rounded-full px-2 py-0.5 text-[11px] font-semibold ${phase === "done" || phase === "travel" ? "bg-ok-soft text-ok-ink shadow-sm" : "bg-surface-solid text-muted"}`}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}>{text}</div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const SPEEDS = [0.5, 1, 2] as const;

/** The controls in the row above the canvas: play or pause, step back and forward, start again, speed, the data it started with, and a plain sentence about where the data is. */
export function PlayBar({ result, pos, playing, speed, onToggle, onNext, onBack, onRestart, onSpeed, onData, onClose }: {
  result: PreviewOk; pos: Pos; playing: boolean; speed: number; onToggle: () => void; onNext: () => void; onBack: () => void; onRestart: () => void; onSpeed: (s: number) => void; onData: () => void; onClose: () => void;
}) {
  const finished = isFinished(result, pos), n = result.steps.length, shownAt = Math.min(pos.at + 1, n);
  const tone = finished ? (result.outcome === "succeeded" ? "text-ok-ink" : "text-danger-ink") : "text-fg";
  return (
    <div role="region" aria-label="Play controls" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-surface px-3 py-2">
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Previous step" title="Previous step" onClick={onBack} disabled={pos.at === 0 && pos.stage !== "done"} className="grid h-9 w-9 place-items-center rounded-full hover:bg-sunken disabled:opacity-40"><SkipBack size={16} aria-hidden /></button>
        {finished
          ? <button type="button" aria-label="Play again" title="Play again" onClick={onRestart} className="grid h-10 w-10 place-items-center rounded-full bg-fg text-bg"><RotateCcw size={17} aria-hidden /></button>
          : <button type="button" aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"} onClick={onToggle} className="grid h-10 w-10 place-items-center rounded-full bg-fg text-bg">{playing ? <Pause size={17} aria-hidden /> : <Play size={17} aria-hidden className="translate-x-px" />}</button>}
        <button type="button" aria-label="Next step" title="Next step" onClick={onNext} disabled={finished} className="grid h-9 w-9 place-items-center rounded-full hover:bg-sunken disabled:opacity-40"><SkipForward size={16} aria-hidden /></button>
      </div>
      <div className="min-w-[200px] flex-1" aria-live="polite">
        <p className="text-[11px] font-semibold tracking-wide text-muted uppercase">Step {shownAt} of {n} · {result.trigger.source === "yours" ? "your data" : "example data"}</p>
        <p className={`text-[13px] leading-snug font-medium ${tone}`}>{caption(result, pos)}</p>
      </div>
      <div className="flex items-center gap-1">
        <span role="group" aria-label="Speed" className="flex rounded-full bg-sunken p-0.5">{SPEEDS.map((s) => <button key={s} type="button" aria-pressed={speed === s} onClick={() => onSpeed(s)} className={`rounded-full px-2 py-1 text-[12px] font-semibold ${speed === s ? "bg-solid shadow-sm" : "text-muted"}`}>{s}×</button>)}</span>
        <Button onClick={onData}>Change the data</Button>
        <button type="button" aria-label="Close play" title="Close" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full hover:bg-sunken"><X size={16} aria-hidden /></button>
      </div>
    </div>
  );
}

/** Lets someone start the play with their own data, to see another path through the flow. */
export function PlayDataDialog({ initial, onRun, onClose }: { initial: unknown; onRun: (data: Record<string, unknown>) => void; onClose: () => void }) {
  const [text, setText] = useState(() => JSON.stringify(initial ?? {}, null, 2)), [err, setErr] = useState<string | null>(null);
  const go = () => {
    try { const j = JSON.parse(text); if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error(); onRun(j as Record<string, unknown>); }
    catch { setErr("This must be a JSON object, for example {\"orderId\": \"123\"}"); }
  };
  return (
    <Modal title="Change the data it starts with" onClose={onClose}>
      <p className="text-[13px] text-muted">This is what the first step hands on. Change a value (an amount, a type, a status) and play again: the steps that use it may take another path.</p>
      <label className="mt-3 block text-[13px] font-medium">Starting data (JSON)
        <textarea value={text} onChange={(e) => { setText(e.target.value); setErr(null); }} rows={10} spellCheck={false} className="field mt-1 w-full font-mono text-[12px]" />
      </label>
      {err && <p role="alert" className="mt-2 rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
      <div className="mt-4 flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={go}><Play size={14} aria-hidden />Play with this</Button></div>
    </Modal>
  );
}
