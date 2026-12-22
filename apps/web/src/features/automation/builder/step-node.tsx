"use client";

import { Handle, Position, type NodeProps } from "@xyflow/react";
import { AlertTriangle, CircleCheck, CircleSlash, Clock, Hourglass, Loader, XCircle } from "lucide-react";
import { duration } from "@/lib/automation/format";
import type { StepData } from "./model";

export interface RunInfo { status: string; ms: number | null; attempt: number }
export interface StepView extends StepData {
  /** From the node catalog. Missing means the type is not registered on this server. */
  def: { name: string; inputs: string[]; outputs: string[]; category: string; runnable: boolean } | null;
  issues: { errors: number; warnings: number };
  run?: RunInfo | null;
  /** In run view: the execution finished and this node never ran. */
  skipped?: boolean;
}

const RUN_STYLE: Record<string, { label: string; ring: string; Icon: typeof Loader; spin?: boolean }> = {
  COMPLETED: { label: "Completed", ring: "ring-ok", Icon: CircleCheck },
  RUNNING: { label: "Running", ring: "ring-info", Icon: Loader, spin: true },
  RETRYING: { label: "Retrying", ring: "ring-warn", Icon: Loader, spin: true },
  QUEUED: { label: "Queued", ring: "ring-info", Icon: Clock },
  PENDING: { label: "Waiting", ring: "ring-line", Icon: Clock },
  FAILED: { label: "Failed", ring: "ring-danger", Icon: XCircle },
  TIMED_OUT: { label: "Timed out", ring: "ring-danger", Icon: XCircle },
  CANCELLED: { label: "Cancelled", ring: "ring-line", Icon: CircleSlash },
  WAITING_APPROVAL: { label: "Waiting approval", ring: "ring-warn", Icon: Hourglass },
};
export const runLabel = (s: string) => RUN_STYLE[s]?.label ?? s;

/** One box on the canvas. Handles come from the registered definition, so a node can only be wired the way the engine allows. */
export function StepNode({ data, selected }: NodeProps & { data: StepView }) {
  const d = data, def = d.def, run = d.run, st = run ? RUN_STYLE[run.status] : undefined;
  const ring = st ? `ring-2 ${st.ring}` : selected ? "ring-2 ring-chart-1" : d.issues.errors ? "ring-2 ring-danger" : "ring-1 ring-line";
  const ins = def?.inputs ?? ["in"], outs = def?.outputs ?? [];
  const rows = Math.max(ins.length, outs.length, 1);
  return (
    <div className={`w-[210px] rounded-xl bg-solid text-[13px] shadow-sm ${ring} ${d.enabled ? "" : "opacity-60"} ${d.skipped ? "opacity-45" : ""}`} aria-label={`${d.name}, ${def?.name ?? d.nodeType}`}>
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <span className="min-w-0 flex-1 truncate font-semibold" title={d.name}>{d.name}</span>
        {d.issues.errors > 0 && <span title={`${d.issues.errors} problem(s)`} className="text-danger"><AlertTriangle size={14} aria-label="Has problems" /></span>}
        {!d.issues.errors && d.issues.warnings > 0 && <span title={`${d.issues.warnings} warning(s)`} className="text-warn"><AlertTriangle size={14} aria-label="Has warnings" /></span>}
      </div>
      <p className="truncate px-3 pb-2 text-[12px] text-muted" title={d.nodeType}>{def ? def.name : <span className="text-danger-ink">Unknown type: {d.nodeType}</span>}{d.enabled ? "" : " · switched off"}</p>
      {(run || d.skipped) && (
        <p className="flex items-center gap-1.5 border-t border-line px-3 py-1.5 text-[12px]">
          {st ? <><st.Icon size={13} aria-hidden className={st.spin ? "animate-spin" : ""} /><span className="font-medium">{st.label}</span>{run?.ms != null && <span className="ml-auto tabular-nums text-muted">{duration(run.ms)}</span>}{run && run.attempt > 1 && <span className="text-muted">try {run.attempt}</span>}</> : <><CircleSlash size={13} aria-hidden /><span className="text-muted">Skipped</span></>}
        </p>
      )}
      <div className="relative" style={{ height: rows * 18 + 8 }}>
        {ins.map((h, i) => <Handle key={`i-${h}`} id={h} type="target" position={Position.Left} style={{ top: 12 + i * 18 }} aria-label={`Input ${h}`} />)}
        {outs.map((h, i) => (
          <span key={`o-${h}`}>
            <Handle id={h} type="source" position={Position.Right} style={{ top: 12 + i * 18 }} aria-label={`Output ${h}`} />
            {outs.length > 1 && <span className="absolute right-3 text-[11px] text-muted" style={{ top: 4 + i * 18 }}>{h}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}
