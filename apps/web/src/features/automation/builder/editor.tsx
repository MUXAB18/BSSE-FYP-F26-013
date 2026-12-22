"use client";

import "@xyflow/react/dist/style.css";
import { applyEdgeChanges, applyNodeChanges, Background, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type EdgeChange, type NodeChange } from "@xyflow/react";
import { ArrowLeft, Copy, LayoutGrid, PanelBottom, PanelLeft, PanelRight, Play, Redo2, Save, Settings2, Square, Undo2, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import { Confirm, ErrorState, Skeleton, StatusBadge } from "@/components/automation/kit";
import { Button, Field, Modal, PageHeader } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { useQuery } from "@/lib/automation/hooks";
import { errorText } from "@/lib/automation/hooks";
import { useSession } from "@/lib/automation/session";
import { useToast } from "@/lib/automation/toast";
import type { CatalogNode, ExecutionDetail, Issue, PreviewOk, PreviewResult, VersionDetail, VersionRow, WorkflowBase } from "@/lib/automation/types";
import { useGo } from "../shared";
import { BottomPanel, type BottomTab } from "./bottom";
import { amend, autoLayout, duplicateNodes, edgeKey, fingerprint, fromFlow, idProblem, issuesByNode, newHistory, newNodeId, record, redo, renameNode, toFlow, undo, type FlowEdge, type FlowNode, type GraphDto, type History, type Snapshot } from "./model";
import { EdgeInspector, DRAG_TYPE, Library, NodeInspector } from "./panels";
import { PlayBar, PlayEdge, PlayJsonDialog, type PlayEdgeData } from "./play";
import { back, bodyOf, brief, changesIn, chipOf, edgePhase, nextPos, NO_CHANGES, nodePhase, skipTo, START, stageMs, without, type Decision, type PlayRequest, type Pos } from "./play-model";
import { StepNode, type RunInfo, type StepView } from "./step-node";

const nodeTypes = { step: StepNode }, edgeTypes = { flow: PlayEdge };
/** Someone who asks their system for less motion gets a quick, still play: each step simply appears. */
const motionQuery = "(prefers-reduced-motion: reduce)";
const onMotion = (cb: () => void) => { const m = window.matchMedia(motionQuery); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); };
interface PlayState { result: PreviewOk; pos: Pos; playing: boolean; speed: number; /** A step the person clicked, so the data panel stays on it. */ pin: string | null }
const clone = (s: Snapshot): Snapshot => ({ nodes: s.nodes.map((n) => ({ ...n, selected: false, data: { ...n.data } })), edges: s.edges.map((e) => ({ ...e, selected: false })) });

/** Container: loads the workflow, its versions and the node catalog, then mounts the editor for the version being looked at. */
export function BuilderEditor({ workflowId }: { workflowId: string }) {
  const wf = useQuery<WorkflowBase>(`/workflows/${workflowId}`);
  const versions = useQuery<VersionRow[]>(`/workflows/${workflowId}/versions`);
  const catalog = useQuery<{ items: CatalogNode[] }>("/node-types");
  const [viewNo, setViewNo] = useState<number | null>(null), [rev, setRev] = useState(0);
  const vs = versions.data ?? [];
  const defaultNo = vs.find((v) => v.status === "DRAFT")?.versionNo ?? vs.find((v) => v.active)?.versionNo ?? vs[0]?.versionNo ?? null;
  const showNo = viewNo ?? defaultNo;
  const graph = useQuery<VersionDetail>(showNo ? `/workflows/${workflowId}/versions/${showNo}` : null);

  const err = wf.error ?? versions.error ?? catalog.error ?? graph.error;
  if (err && !(wf.data && versions.data && catalog.data && graph.data)) return <><PageHeader title="Builder" /><ErrorState error={err} onRetry={() => { wf.reload(); versions.reload(); catalog.reload(); graph.reload(); }} /></>;
  if (!wf.data || !versions.data || !catalog.data || (showNo && !graph.data)) return <><PageHeader title="Builder" /><Skeleton className="h-[60vh] w-full" /></>;
  if (!showNo || !graph.data) return <><PageHeader title={wf.data.name} /><p className="text-muted">This workflow has no saved version yet.</p></>;
  return (
    <ReactFlowProvider key={`${workflowId}:${showNo}:${rev}:${graph.data.status}:${JSON.stringify(graph.data.graph).length}`}>
      <Body wf={wf.data} versions={vs} catalog={catalog.data.items} initial={graph.data.graph} versionNo={showNo} versionStatus={graph.data.status}
        reload={() => { wf.reload(); versions.reload(); }} reopen={(no) => { setViewNo(no); setRev((r) => r + 1); wf.reload(); versions.reload(); graph.reload(); }} />
    </ReactFlowProvider>
  );
}

interface BodyProps { wf: WorkflowBase; versions: VersionRow[]; catalog: CatalogNode[]; initial: VersionDetail["graph"]; versionNo: number; versionStatus: string; reload: () => void; reopen: (no: number | null) => void }
type Validation = { checking: boolean; error: string | null; issues: Issue[]; ok: boolean | null; errors: number; warnings: number; at: number | null; key: string };

function Body({ wf, versions, catalog, initial, versionNo, versionStatus, reload, reopen }: BodyProps) {
  const { can, role } = useSession(), toast = useToast(), go = useGo(), rf = useReactFlow();
  const byType = useMemo(() => new Map(catalog.map((c) => [c.type, c])), [catalog]);
  const events = useQuery<{ events?: { type: string }[] } | { type: string }[]>("/event-catalog");
  const topics = (Array.isArray(events.data) ? events.data : (events.data?.events ?? [])).map((e) => e.type);

  const first = useMemo(() => toFlow(initial as GraphDto), [initial]);
  const [snap, setSnap] = useState<Snapshot>(first), [hist, setHist] = useState<History>(() => newHistory(first));
  const [savedFp, setSavedFp] = useState(() => fingerprint(first.nodes, first.edges));
  const lastEdit = useRef<{ key: string; at: number } | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const { nodes, edges } = snap;
  const fp = useMemo(() => fingerprint(nodes, edges), [nodes, edges]);
  const dirty = fp !== savedFp;

  const isDraft = versionStatus === "DRAFT", archived = wf.status === "ARCHIVED";
  const hasDraft = versions.some((v) => v.status === "DRAFT");
  const canEdit = can("workflows.write") && isDraft && !archived;
  const [runId, setRunId] = useState<string | null>(null);
  const [play, setPlay] = useState<PlayState | null>(null), [playBusy, setPlayBusy] = useState(false), [playData, setPlayData] = useState(false);
  /** What the person playing has changed from the made-up defaults, and the step whose example they are editing. */
  const [playReq, setPlayReq] = useState<PlayRequest>(NO_CHANGES), [editStep, setEditStep] = useState<string | null>(null);
  const reduced = useSyncExternalStore(onMotion, () => window.matchMedia(motionQuery).matches, () => false);
  const readOnly = !canEdit || runId !== null || play !== null;

  // ---- panels
  const wide = typeof window === "undefined" ? true : window.innerWidth >= 1280;
  const [showLib, setShowLib] = useState(wide), [showInsp, setShowInsp] = useState(wide), [showBottom, setShowBottom] = useState(true), [tab, setTab] = useState<BottomTab>("problems");

  // ---- changes
  const commit = useCallback((next: Snapshot, coalesce?: string) => {
    setSnap(next);
    setHist((h) => {
      const now = Date.now(), prev = lastEdit.current;
      if (coalesce && prev && prev.key === coalesce && now - prev.at < 1000) { lastEdit.current = { key: coalesce, at: now }; return amend(h, next); }
      lastEdit.current = coalesce ? { key: coalesce, at: now } : null;
      return record(h, next);
    });
  }, []);
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const next = { nodes: applyNodeChanges(changes, nodes) as FlowNode[], edges };
    const removed = new Set(changes.filter((c) => c.type === "remove").map((c) => (c as { id: string }).id));
    if (removed.size) next.edges = edges.filter((e) => !removed.has(e.source) && !removed.has(e.target));
    if (changes.some((c) => c.type === "remove" || (c.type === "position" && c.dragging === false))) commit(next); else setSnap(next);
  }, [nodes, edges, commit]);
  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const next = { nodes, edges: applyEdgeChanges(changes, edges) as FlowEdge[] };
    if (changes.some((c) => c.type === "remove")) commit(next); else setSnap(next);
  }, [nodes, edges, commit]);
  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target) return;
    const e: FlowEdge = { source: c.source, sourceHandle: c.sourceHandle ?? "default", target: c.target, targetHandle: c.targetHandle ?? "in", id: "" };
    e.id = edgeKey({ from: e.source, fromHandle: e.sourceHandle, to: e.target, toHandle: e.targetHandle });
    if (edges.some((x) => x.id === e.id)) return;
    commit({ nodes, edges: [...edges, e] });
  }, [nodes, edges, commit]);
  const isValidConnection = useCallback((c: { source: string | null; target: string | null; sourceHandle?: string | null; targetHandle?: string | null }) => !!c.source && !!c.target && c.source !== c.target, []);

  const addNode = useCallback((type: string, at?: { x: number; y: number }) => {
    const def = byType.get(type); if (!def || readOnly) return;
    const id = newNodeId(type, nodes.map((n) => n.id));
    const rect = frame.current?.getBoundingClientRect();
    const pos = at ?? (rect ? rf.screenToFlowPosition({ x: rect.left + rect.width / 2 - 100 + (nodes.length % 5) * 24, y: rect.top + rect.height / 2 - 40 + (nodes.length % 5) * 24 }) : { x: 0, y: 0 });
    const n: FlowNode = { id, type: "step", position: pos, selected: true, data: { nodeType: type, name: def.name, version: def.version, enabled: true, config: structuredClone(def.configDefaults ?? {}), inputs: {} } };
    commit({ nodes: [...nodes.map((x) => ({ ...x, selected: false })), n], edges });
    setShowInsp(true); if (window.innerWidth < 1500) setShowLib(false);
  }, [byType, readOnly, nodes, edges, rf, commit]);
  const onDrop = (e: DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_TYPE); if (!type) return;
    e.preventDefault(); addNode(type, rf.screenToFlowPosition({ x: e.clientX - 100, y: e.clientY - 20 }));
  };

  const selected = nodes.filter((n) => n.selected), selectedEdge = edges.filter((e) => e.selected);
  const deleteSelected = useCallback(() => {
    if (readOnly) return;
    const ids = new Set(nodes.filter((n) => n.selected).map((n) => n.id)), eids = new Set(edges.filter((e) => e.selected).map((e) => e.id));
    if (!ids.size && !eids.size) return;
    commit({ nodes: nodes.filter((n) => !ids.has(n.id)), edges: edges.filter((e) => !eids.has(e.id) && !ids.has(e.source) && !ids.has(e.target)) });
  }, [readOnly, nodes, edges, commit]);
  const duplicateSelected = useCallback(() => {
    if (readOnly || !selected.length) return;
    const d = duplicateNodes(nodes, edges, selected.map((n) => n.id));
    commit({ nodes: [...nodes.map((n) => ({ ...n, selected: false })), ...d.nodes.map((n) => ({ ...n, selected: true }))], edges: [...edges, ...d.edges] });
  }, [readOnly, selected, nodes, edges, commit]);
  const patchNode = useCallback((id: string, patch: (d: FlowNode["data"]) => FlowNode["data"], key: string) => {
    commit({ nodes: nodes.map((n) => (n.id === id ? { ...n, data: patch(n.data) } : n)), edges }, key);
  }, [nodes, edges, commit]);
  const doUndo = useCallback(() => { setHist((h) => { const n = undo(h); if (n !== h) setSnap(clone(n.present)); return n; }); }, []);
  const doRedo = useCallback(() => { setHist((h) => { const n = redo(h); if (n !== h) setSnap(clone(n.present)); return n; }); }, []);
  const layout = () => { if (readOnly) return; commit({ nodes: autoLayout(nodes, edges), edges }); setTimeout(() => void rf.fitView({ padding: 0.2, duration: 200 }), 50); };
  const focusNode = (id: string) => { setSnap((s) => ({ ...s, nodes: s.nodes.map((n) => ({ ...n, selected: n.id === id })) })); const n = nodes.find((x) => x.id === id); if (n) void rf.setCenter(n.position.x + 100, n.position.y + 30, { zoom: 1, duration: 250 }); setShowInsp(true); if (window.innerWidth < 1500) setShowLib(false); };

  // ---- server validation (never assumed from how the canvas looks)
  const [val, setVal] = useState<Validation | null>(null);
  const seq = useRef(0);
  const validate = useCallback(async (graph: GraphDto) => {
    const mine = ++seq.current;
    setVal((v) => ({ ...(v ?? { issues: [], ok: null, errors: 0, warnings: 0, at: null, key: "" }), checking: true, error: null }));
    try {
      const r = await api.post<{ ok: boolean; errors: number; warnings: number; issues: Issue[] }>("/workflows/validate", { graph });
      if (mine === seq.current) setVal({ checking: false, error: null, issues: r.issues, ok: r.ok, errors: r.errors, warnings: r.warnings, at: Date.now(), key: JSON.stringify(graph) });
    } catch (e) { if (mine === seq.current) setVal((v) => ({ ...(v ?? { issues: [], ok: null, errors: 0, warnings: 0, at: null, key: "" }), checking: false, error: errorText(e), ok: false })); }
  }, []);
  const graphNow = useMemo(() => fromFlow(nodes, edges), [nodes, edges]);
  const first1 = useRef(true);
  useEffect(() => {
    if (runId) return;
    const t = setTimeout(() => void validate(graphNow), first1.current ? 100 : 900);
    first1.current = false;
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fp, runId]);
  const issueMap = useMemo(() => issuesByNode(val?.issues ?? []), [val]);

  // ---- save / publish / lifecycle
  const [busy, setBusy] = useState<string | null>(null), [dialog, setDialog] = useState<null | "publish" | "pause" | "resume" | "settings" | "duplicate" | "discard-open" | { rename: string } | { risky: string[] } | { edit: number } | { reveal: { url: string; secret?: string }[] }>(null);
  const save = useCallback(async (note?: string): Promise<boolean> => {
    if (!canEdit) return false;
    setBusy("save");
    try {
      const r = await api.put<{ versionNo: number; issues: Issue[] }>(`/workflows/${wf.id}/draft`, { graph: graphNow, ...(note ? { changeNote: note } : {}) });
      setSavedFp(fp); reload(); toast.ok(`Draft saved as v${r.versionNo}`);
      return true;
    } catch (e) { toast.fail(errorText(e)); return false; } finally { setBusy(null); }
  }, [canEdit, wf.id, graphNow, fp, reload, toast]);
  const publish = async (confirm = false) => {
    if (dirty && !(await save())) throw new Error("Save failed, so nothing was published.");
    let r: { versionNo: number; triggers: { kind: string; webhook?: { url: string; secret?: string } }[] };
    try { r = await api.post(`/workflows/${wf.id}/publish`, confirm ? { confirm: true } : {}); }
    catch (e) {
      // A workflow installed from a library template that could reach a buyer, change a record or create a financial document asks for a second, explicit yes.
      if (e instanceof ApiError && e.code === "confirmation_required") { setTimeout(() => setDialog({ risky: e.problems }), 50); return; }
      throw e;
    }
    toast.ok(`Published v${r.versionNo}. It is now live.`);
    const hooks = r.triggers.filter((t) => t.webhook).map((t) => t.webhook!);
    reload(); reopen(r.versionNo);
    if (hooks.length) setTimeout(() => setDialog({ reveal: hooks }), 50);
  };
  const act = async (path: string, ok: string) => { await api.post(`/workflows/${wf.id}/${path}`, {}); toast.ok(ok); reload(); };

  const pendingOpen = useRef<(() => void) | null>(null);
  const requestOpen = (then: () => void) => { if (dirty && canEdit) { pendingOpen.current = then; setDialog("discard-open"); } else then(); };
  const openVersion = (no: number) => requestOpen(() => reopen(no));

  // ---- run overlay
  const run = useQuery<ExecutionDetail>(runId ? `/executions/${runId}` : null, undefined, { poll: runId ? 2500 : 0 });
  const runVersion = useQuery<VersionDetail>(runId && run.data?.versionNo ? `/workflows/${wf.id}/versions/${run.data.versionNo}` : null);
  const runFlow = useMemo(() => (runVersion.data ? toFlow(runVersion.data.graph as GraphDto) : null), [runVersion.data]);
  const finished = run.data ? ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(run.data.status) : false;
  const runMap = useMemo(() => {
    const m = new Map<string, RunInfo>();
    for (const n of run.data?.nodes ?? []) m.set(n.id, { status: n.status, ms: n.startedAt && n.finishedAt ? new Date(n.finishedAt).getTime() - new Date(n.startedAt).getTime() : null, attempt: n.attempt });
    return m;
  }, [run.data]);
  const [runSel, setRunSel] = useState<string | null>(null);
  const selectRun = (id: string | null) => { setRunId(id); setRunSel(null); if (id) { setPlay(null); setTab("data"); } };

  // ---- play: walk the canvas graph (saved or not) and show the data moving through it. The server works the path out; the screen only replays it.
  /** Asks the server to play with these changes. Answers with a sentence when it cannot (the caller shows it), or null once the play has started. */
  const fetchPlay = useCallback(async (req: PlayRequest, keepPin: string | null = null): Promise<string | null> => {
    setPlayBusy(true);
    try {
      const r = await api.post<PreviewResult>("/workflows/preview", { graph: graphNow, ...bodyOf(req) });
      if (r.ok) { setRunId(null); setPlayReq(req); setPlay((old) => ({ result: r, pos: START, playing: true, speed: old?.speed ?? 1, pin: keepPin })); setTab("data"); setShowBottom(true); setTimeout(() => void rf.fitView({ padding: 0.12, duration: 350, maxZoom: 1.1 }), 120); return null; }
      if (r.issues.length) { void validate(graphNow); setTab("problems"); setShowBottom(true); return "This flow has problems to fix before it can play."; }
      return r.unsupported ?? "This flow cannot be played yet.";
    } catch (e) { return errorText(e); } finally { setPlayBusy(false); }
  }, [graphNow, validate, rf]);
  const startPlay = useCallback(async (req: PlayRequest = NO_CHANGES) => { const msg = await fetchPlay(req); if (msg) toast.fail(msg); }, [fetchPlay, toast]);
  const withChange = (f: (r: PlayRequest) => PlayRequest, pin: string | null = null) => async () => { const msg = await fetchPlay(f(playReq), pin); if (msg) toast.fail(msg); };
  useEffect(() => {
    if (!play?.playing) return;
    if (!nextPos(play.result, play.pos)) return;
    const t = setTimeout(() => setPlay((p) => { const n = p && nextPos(p.result, p.pos); return p && n ? { ...p, pos: n } : p; }), stageMs(play.pos, play.speed, reduced));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [play?.playing, play?.pos.at, play?.pos.stage, play?.speed, play?.result, reduced]);
  const playing = play && !runId ? play : null;
  const playSel = playing ? playing.pin ?? playing.result.steps[playing.pos.at]?.nodeId ?? null : null;

  const shown = runId && runFlow ? runFlow : snap;
  const displayNodes = useMemo(() => shown.nodes.map((n): FlowNode => {
    const def = byType.get(n.data.nodeType), r = runId ? runMap.get(n.id) ?? null : null;
    const step = playing?.result.steps.find((s) => s.nodeId === n.id), phase = playing ? nodePhase(playing.result, playing.pos, n.id) : null;
    const pv = playing && phase ? { phase, kind: step?.kind ?? null, chip: step ? chipOf(step) : null, edited: step?.overridden ?? false } : null;
    const view: StepView = { ...n.data, def: def ? { name: def.name, inputs: def.inputs, outputs: def.outputs, category: def.category, runnable: def.runnable } : null, issues: runId || playing ? { errors: 0, warnings: 0 } : issueMap[n.id] ?? { errors: 0, warnings: 0 }, run: r, skipped: !!runId && finished && !r, play: pv };
    return { ...n, selected: runId ? n.id === runSel : playing ? n.id === playing.pin : n.selected, data: view };
  }), [shown.nodes, byType, runId, runMap, finished, issueMap, runSel, playing]);
  const issueEdges = useMemo(() => new Set((val?.issues ?? []).filter((i) => i.level === "error" && i.edgeId).map((i) => i.edgeId!)), [val]);
  const displayEdges = useMemo(() => shown.edges.map((e) => {
    const src = shown.nodes.find((n) => n.id === e.source), outs = byType.get(src?.data.nodeType ?? "")?.outputs ?? [];
    const label = [outs.length > 1 ? e.sourceHandle : "", e.data?.condition ? "if …" : ""].filter(Boolean).join(" ");
    if (playing) {
      const pe = playing.result.edges.find((x) => x.id === e.id), from = playing.result.steps.find((s) => s.nodeId === e.source);
      const data: PlayEdgeData = { phase: pe ? edgePhase(playing.result, playing.pos, pe) : "waiting", chip: from ? brief(from.output) : undefined, label: label || undefined, ms: stageMs({ at: 0, stage: "travel" }, playing.speed, reduced) };
      return { ...e, type: "flow", label: undefined, markerEnd: { type: MarkerType.ArrowClosed }, data };
    }
    const bad = !runId && issueEdges.has(e.id);
    return { ...e, label: label || undefined, markerEnd: { type: MarkerType.ArrowClosed }, style: bad ? { stroke: "var(--color-danger)", strokeWidth: 2 } : undefined, labelStyle: { fontSize: 11 } };
  }), [shown, byType, runId, issueEdges, playing, reduced]);

  // ---- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null, typing = !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      if (mod && k === "s") { e.preventDefault(); if (canEdit && dirty) void save(); return; }
      if (typing) { if (e.key === "Escape") (el as HTMLElement).blur(); return; }
      if (mod && k === "z") { e.preventDefault(); if (readOnly) return; if (e.shiftKey) doRedo(); else doUndo(); return; }
      if (mod && k === "y") { e.preventDefault(); if (!readOnly) doRedo(); return; }
      if (mod && k === "d") { e.preventDefault(); duplicateSelected(); return; }
      if (mod && k === "enter") { e.preventDefault(); void validate(graphNow); return; }
      if (e.key === "/") { e.preventDefault(); setShowLib(true); setTimeout(() => document.getElementById("node-search")?.focus(), 30); return; }
      if (e.key === "Escape") setSnap((s) => ({ nodes: s.nodes.map((n) => ({ ...n, selected: false })), edges: s.edges.map((x) => ({ ...x, selected: false })) }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, dirty, readOnly, save, doUndo, doRedo, duplicateSelected, validate, graphNow]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  // ---- rendering
  const oneNode = selected.length === 1 && !selectedEdge.length ? selected[0] : null, oneEdge = !oneNode && selectedEdge.length === 1 && !selected.length ? selectedEdge[0] : null;
  const liveNo = versions.find((v) => v.active)?.versionNo ?? null;
  const canTest = can("workflows.run") && wf.status === "ACTIVE" && liveNo !== null;
  const testHint = wf.status === "ACTIVE" ? (liveNo ? null : "Publish first.") : wf.status === "PAUSED" ? "The workflow is paused. Resume it to run a test." : wf.status === "ARCHIVED" ? "Archived workflows cannot run." : "Test runs use the published version. Publish this workflow first.";

  return (
    <div ref={frame} className="flex h-[calc(100dvh-8.5rem)] min-h-[560px] flex-col gap-2" aria-label="Workflow editor">
      <PageHeader title={wf.name} sub="Workflow builder" />
      <div role="toolbar" aria-label="Editor toolbar" className="flex flex-wrap items-center gap-1.5 rounded-xl bg-surface px-2.5 py-2">
        <button type="button" onClick={() => requestOpen(() => go("/automation/workflows"))} className="grid h-8 w-8 place-items-center rounded-full hover:bg-sunken" aria-label="Back to workflows"><ArrowLeft size={16} aria-hidden /></button>
        <span className="mr-1 max-w-[220px] truncate text-[14px] font-semibold" title={wf.name}>{wf.name}</span>
        <StatusBadge status={wf.status} />
        <span className="text-[12px] text-muted">{isDraft ? `Draft v${versionNo}` : `v${versionNo}${versions.find((v) => v.versionNo === versionNo)?.active ? " (live)" : " (read only)"}`}{dirty ? " · unsaved changes" : ""}</span>
        <span className="mx-1 h-5 w-px bg-line" aria-hidden />
        <Tool label="Undo (Ctrl+Z)" onClick={doUndo} disabled={readOnly || !hist.past.length}><Undo2 size={15} /></Tool>
        <Tool label="Redo (Ctrl+Shift+Z)" onClick={doRedo} disabled={readOnly || !hist.future.length}><Redo2 size={15} /></Tool>
        <Tool label="Arrange automatically" onClick={layout} disabled={readOnly}><LayoutGrid size={15} /></Tool>
        <Tool label="Duplicate selected (Ctrl+D)" onClick={duplicateSelected} disabled={readOnly || !selected.length}><Copy size={15} /></Tool>
        <span className="mx-1 h-5 w-px bg-line" aria-hidden />
        <Tool label={showLib ? "Hide node library" : "Show node library"} onClick={() => setShowLib((v) => !v)} pressed={showLib}><PanelLeft size={15} /></Tool>
        <Tool label={showInsp ? "Hide settings panel" : "Show settings panel"} onClick={() => setShowInsp((v) => !v)} pressed={showInsp}><PanelRight size={15} /></Tool>
        <Tool label={showBottom ? "Hide bottom panel" : "Show bottom panel"} onClick={() => setShowBottom((v) => !v)} pressed={showBottom}><PanelBottom size={15} /></Tool>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {can("workflows.read") && !runId && (playing
            ? <Button onClick={() => setPlay(null)}><Square size={13} aria-hidden />Stop</Button>
            : <Button onClick={() => void startPlay(NO_CHANGES)} disabled={!nodes.length || playBusy} className="bg-ok-soft text-ok-ink hover:brightness-95"><Play size={14} aria-hidden />{playBusy ? "Working it out…" : "Play"}</Button>)}
          <Button onClick={() => { void validate(graphNow); setTab("problems"); setShowBottom(true); }} disabled={!!runId || !!playing || val?.checking}>{val?.checking ? "Checking…" : "Validate"}</Button>
          {can("workflows.write") && <Button onClick={() => setDialog("settings")}><Settings2 size={14} aria-hidden />Settings</Button>}
          {can("workflows.write") && <Button onClick={() => requestOpen(() => setDialog("duplicate"))}>Duplicate workflow</Button>}
          {canEdit && <Button onClick={() => void save()} disabled={!dirty || busy === "save"}><Save size={14} aria-hidden />{busy === "save" ? "Saving…" : "Save draft"}</Button>}
          {can("workflows.publish") && (wf.status === "ACTIVE") && <Button onClick={() => setDialog("pause")}>Pause</Button>}
          {can("workflows.publish") && wf.status === "PAUSED" && <Button onClick={() => setDialog("resume")}>Resume</Button>}
          {canEdit && can("workflows.publish") && <Button variant="primary" onClick={() => setDialog("publish")} disabled={!!runId || val?.ok === false}><Upload size={14} aria-hidden />Publish</Button>}
        </span>
      </div>

      {!isDraft && !archived && !runId && (
        <p className="flex flex-wrap items-center gap-2 rounded-field bg-info-soft px-3 py-2 text-[13px] text-info-ink">
          You are looking at a published version. It cannot be changed; editing makes a new draft and leaves this version as it is.
          {can("workflows.write") && <button type="button" className="font-semibold underline" onClick={() => setDialog({ edit: versionNo })}>Edit as new draft</button>}
          {hasDraft && <button type="button" className="font-semibold underline" onClick={() => openVersion(versions.find((v) => v.status === "DRAFT")!.versionNo)}>Open the existing draft</button>}
        </p>
      )}
      {runId && <p className="flex flex-wrap items-center gap-2 rounded-field bg-info-soft px-3 py-2 text-[13px] text-info-ink">Showing run <code className="font-mono">{runId.slice(0, 8)}</code>{run.data ? ` (v${run.data.versionNo}, ${run.data.status.toLowerCase().replace(/_/g, " ")})` : ""}. Click a step to see its data. <button type="button" className="font-semibold underline" onClick={() => setRunId(null)}>Back to editing view</button></p>}
      {archived && <p className="rounded-field bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">This workflow is archived and cannot be edited.</p>}
      {!can("workflows.write") && <p className="rounded-field bg-sunken px-3 py-2 text-[13px] text-muted">Your role can look at this workflow but not change it.</p>}

      {playing && (
        <PlayBar result={playing.result} pos={playing.pos} playing={playing.playing} speed={playing.speed} changes={changesIn(playReq)}
          onToggle={() => setPlay((p) => p && { ...p, playing: !p.playing })} onNext={() => setPlay((p) => p && { ...p, playing: false, pos: skipTo(p.result, p.pos) })} onBack={() => setPlay((p) => p && { ...p, playing: false, pos: back(p.pos) })}
          onRestart={() => setPlay((p) => p && { ...p, pos: START, playing: true, pin: null })} onSpeed={(s) => setPlay((p) => p && { ...p, speed: s })} onData={() => setPlayData(true)} onReset={() => void withChange(() => NO_CHANGES)()} onClose={() => setPlay(null)} />
      )}
      <div className="flex min-h-0 flex-1 gap-2">
        {showLib && !playing && <div className="w-[232px] shrink-0 overflow-hidden rounded-xl bg-surface"><Library catalog={catalog} onAdd={addNode} disabled={readOnly} /></div>}
        <div className="exora-flow relative min-w-0 flex-1 overflow-hidden rounded-xl bg-surface" onDrop={onDrop} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }} aria-label="Workflow canvas">
          <ReactFlow
            nodes={displayNodes} edges={displayEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={readOnly ? undefined : onNodesChange} onEdgesChange={readOnly ? undefined : onEdgesChange} onConnect={onConnect} isValidConnection={isValidConnection}
            nodesDraggable={!readOnly} nodesConnectable={!readOnly} elementsSelectable deleteKeyCode={readOnly ? null : ["Delete", "Backspace"]} multiSelectionKeyCode={["Meta", "Control", "Shift"]} selectionKeyCode="Shift"
            fitView fitViewOptions={{ padding: 0.25, maxZoom: 1 }} minZoom={0.2} maxZoom={2} proOptions={{ hideAttribution: true }} snapToGrid snapGrid={[10, 10]}
            onNodeClick={(_, n) => { if (runId) { setRunSel(n.id); setTab("data"); setShowBottom(true); } else if (playing) { setPlay((p) => p && { ...p, pin: n.id }); setTab("data"); setShowBottom(true); } }} onPaneClick={() => { if (runId) setRunSel(null); else if (playing) setPlay((p) => p && { ...p, pin: null }); }}
          >
            <Background gap={20} />
            <Controls showInteractive={false} aria-label="Canvas zoom controls" />
            <MiniMap pannable zoomable aria-label="Canvas overview" style={{ width: 140, height: 90 }} className="!hidden md:!block" />
          </ReactFlow>
          {!nodes.length && <p className="pointer-events-none absolute inset-0 grid place-items-center text-[14px] text-muted">Click or drag a node from the library to start.</p>}
        </div>
        {showInsp && !playing && (
          <div className="w-[340px] shrink-0 overflow-hidden rounded-xl bg-surface">
            {oneNode && !runId && !playing ? (
              <NodeInspector node={oneNode} catalog={byType.get(oneNode.data.nodeType)} nodes={nodes} edges={edges} catalogByType={byType} issues={val?.issues ?? []} role={role} readOnly={readOnly} eventTopics={topics}
                onChange={(patch, key) => patchNode(oneNode.id, patch, key)} onRename={(id) => setDialog({ rename: id })} onDuplicate={duplicateSelected} onDelete={deleteSelected} />
            ) : oneEdge && !runId && !playing ? (
              <EdgeInspector edge={oneEdge} readOnly={readOnly} onChange={(c) => commit({ nodes, edges: edges.map((e) => (e.id === oneEdge.id ? { ...e, data: c ? { condition: c } : undefined } : e)) }, `edge:${oneEdge.id}`)} onDelete={deleteSelected} />
            ) : (
              <div className="p-4 text-[13px] text-muted">
                <p className="font-semibold text-fg">{wf.name}</p>
                <p className="mt-1">{nodes.length} step{nodes.length === 1 ? "" : "s"}, {edges.length} connection{edges.length === 1 ? "" : "s"}.</p>
                <p className="mt-3">Select a step to edit its settings and input mappings, or a connection to give it a condition.</p>
                <h3 className="mt-4 font-semibold text-fg">Shortcuts</h3>
                <ul className="mt-1 space-y-0.5"><li>Ctrl/⌘ S: save · Z / Shift Z: undo / redo</li><li>Ctrl/⌘ D: duplicate · Delete: remove</li><li>/: search nodes · Ctrl/⌘ Enter: validate</li><li>Shift-drag: select several</li></ul>
              </div>
            )}
          </div>
        )}
      </div>

      {showBottom && (
        <div className="h-[230px] shrink-0 overflow-hidden rounded-xl bg-surface">
          <BottomPanel tab={tab} onTab={setTab} validation={val} onValidate={() => void validate(graphNow)} onFocusNode={focusNode} workflowId={wf.id} canRun={can("workflows.run")} canTest={canTest} testHint={testHint} dirty={!!val && val.key !== JSON.stringify(graphNow)}
            runId={runId} onSelectRun={selectRun} selectedNodeId={runId ? runSel : null} preview={playing ? {
              result: playing.result, nodeId: playSel, onEditExample: setEditStep,
              onUseDefault: (id) => void withChange((r) => ({ ...r, samples: without(r.samples, id) }), id)(),
              onDecide: (id, d: Decision) => void withChange((r) => ({ ...r, decisions: d === "approved" ? without(r.decisions, id) : { ...r.decisions, [id]: d } }), id)(),
            } : null}
            onTest={async (payload, shadow) => { const r = await api.post<{ executionId: string }>(`/workflows/${wf.id}/executions`, { payload, shadow }); toast.ok("Test started"); setRunId(r.executionId); }}
            versions={versions} viewNo={versionNo} canEdit={can("workflows.write") && !archived} onOpenVersion={openVersion} onRestore={(no) => setDialog({ edit: no })} />
        </div>
      )}

      {playData && playing && (
        <PlayJsonDialog title="Change the data it starts with" label="Starting data (JSON)" initial={playing.result.trigger.data} onClose={() => setPlayData(false)}
          blurb="This is what the first step hands on. Change a value (an amount, a type, a status) and play again: the steps that use it may take another path."
          onRun={(d) => fetchPlay({ ...playReq, payload: d }, playing.pin)}
          {...(playReq.payload ? { onReset: () => fetchPlay({ ...playReq, payload: undefined }, playing.pin), resetLabel: "Use the made-up data" } : {})} />
      )}
      {editStep && playing && (() => {
        const s = playing.result.steps.find((x) => x.nodeId === editStep);
        if (!s) return null;
        return (
          <PlayJsonDialog key={editStep} title={`Change what “${s.name}” gives back`} label="What this step gives back (JSON)" initial={s.output} run="Play with this result" onClose={() => setEditStep(null)}
            blurb="A play does not call this step, because it would read or send something outside. This is the example it hands on. Change it (say, one invoice that is 45 days late) and play again to see where the data goes. It has to keep the shape the step produces."
            onRun={(v) => fetchPlay({ ...playReq, samples: { ...playReq.samples, [editStep]: v } }, editStep)}
            {...(s.overridden ? { onReset: () => fetchPlay({ ...playReq, samples: without(playReq.samples, editStep) }, editStep), resetLabel: "Use the made-up one again" } : {})} />
        );
      })()}

      {dialog === "publish" && (
        <Confirm title="Publish this workflow?" confirm="Publish and go live" onClose={() => setDialog(null)} onConfirm={() => publish()}>
          This freezes the draft as a new version that can never be edited, and makes it the live one. {liveNo ? `Runs already in progress finish on v${liveNo}; new runs use the new version.` : "Its triggers switch on."} {dirty ? "Your unsaved changes are saved first. " : ""}The server checks the graph again and refuses if it is not valid.
        </Confirm>
      )}
      {typeof dialog === "object" && dialog && "risky" in dialog && (
        <Confirm title="This workflow can have real effects" confirm="Yes, publish and go live" onClose={() => setDialog(null)} onConfirm={() => publish(true)}>
          <p>Once it is live, this workflow can:</p>
          <ul className="my-2 list-disc pl-5">{dialog.risky.map((m) => <li key={m}>{m}</li>)}</ul>
          <p>Each of those steps still waits for a person to approve it first. Publish only if you have tested it.</p>
        </Confirm>
      )}
      {dialog === "pause" && <Confirm title="Pause this workflow?" confirm="Pause" onClose={() => setDialog(null)} onConfirm={() => act("pause", "Workflow paused")}>New runs stop and its triggers switch off. Runs in progress carry on.</Confirm>}
      {dialog === "resume" && <Confirm title="Resume this workflow?" confirm="Resume" onClose={() => setDialog(null)} onConfirm={() => act("resume", "Workflow resumed")}>Its triggers switch back on.</Confirm>}
      {dialog === "discard-open" && <Confirm title="Leave without saving?" confirm="Discard changes" danger onClose={() => { pendingOpen.current = null; setDialog(null); }} onConfirm={async () => { const f = pendingOpen.current; pendingOpen.current = null; setSavedFp(fp); setDialog(null); f?.(); }}>You have unsaved changes in the canvas. Leaving drops them. Save the draft first to keep them.</Confirm>}
          {typeof dialog === "object" && dialog && "edit" in dialog && (
        <Confirm title={`Edit v${dialog.edit} as a new draft?`} confirm="Make a draft" onClose={() => setDialog(null)} onConfirm={async () => {
          const no = dialog.edit, live = versions.find((v) => v.versionNo === no)?.active;
          const r = hasDraft || !live ? await api.post<{ versionNo: number }>(`/workflows/${wf.id}/versions/${no}/restore`, {}) : await api.post<{ versionNo: number }>(`/workflows/${wf.id}/draft`, {});
          toast.ok(`Draft v${r.versionNo} is ready to edit`); reopen(r.versionNo);
        }}>{hasDraft ? "A draft already exists; this replaces its contents with a copy of this version. " : ""}The published version stays exactly as it is.</Confirm>
      )}
      {dialog === "settings" && <SettingsDialog wf={wf} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />}
      {dialog === "duplicate" && <DuplicateDialog wf={wf} onClose={() => setDialog(null)} onDone={(id) => { setDialog(null); toast.ok("Copy created as a draft"); go(`/automation/builder?workflow=${id}`); }} />}
      {typeof dialog === "object" && dialog && "rename" in dialog && <RenameDialog id={dialog.rename} taken={nodes.map((n) => n.id).filter((x) => x !== dialog.rename)} onClose={() => setDialog(null)} onDone={(to) => { const r = renameNode(nodes, edges, dialog.rename, to); commit({ nodes: r.nodes.map((n) => ({ ...n, selected: n.id === to })), edges: r.edges }); setDialog(null); }} />}
      {typeof dialog === "object" && dialog && "reveal" in dialog && (
        <Modal title="Webhook details" onClose={() => setDialog(null)}>
          <p className="text-[13px] text-muted">Copy these now. A secret is shown once.</p>
          {dialog.reveal.map((h, i) => <div key={i} className="mt-3 space-y-1"><label className="block text-[13px] font-medium">Address<input readOnly value={h.url} className="field mt-1 w-full font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} /></label>{h.secret ? <label className="block text-[13px] font-medium">Secret<input readOnly value={h.secret} className="field mt-1 w-full font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} /></label> : <p className="text-[12px] text-muted">Your role cannot see the secret; ask an owner or manager.</p>}</div>)}
          <div className="mt-4 flex justify-end"><Button variant="primary" onClick={() => setDialog(null)}>Done</Button></div>
        </Modal>
      )}
    </div>
  );
}

function Tool({ label, onClick, disabled, pressed, children }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: React.ReactNode }) {
  return <button type="button" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className={`grid h-8 w-8 place-items-center rounded-full hover:bg-sunken disabled:opacity-40 ${pressed ? "bg-sunken" : ""}`}>{children}</button>;
}

function SettingsDialog({ wf, onClose, onSaved }: { wf: WorkflowBase; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(wf.name), [desc, setDesc] = useState(wf.description ?? ""), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  return (
    <Modal title="Workflow settings" onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) { setErr("Give the workflow a name."); return; } setBusy(true); setErr(null); try { await api.patch(`/workflows/${wf.id}`, { name: name.trim(), description: desc.trim() || null }); toast.ok("Settings saved"); onSaved(); } catch (x) { setErr(errorText(x)); setBusy(false); } }}>
        <Field label="Name">{(a) => <input {...a} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Description">{(a) => <textarea {...a} rows={3} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} />}</Field>
        <p className="text-[12px] text-muted">Status {wf.status.toLowerCase()} · live version {wf.activeVersionNo ? `v${wf.activeVersionNo}` : "none"} · created {new Date(wf.createdAt).toLocaleDateString("en-GB")}. Name and description are not part of a version, so changing them does not create one.</p>
        {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}
function DuplicateDialog({ wf, onClose, onDone }: { wf: WorkflowBase; onClose: () => void; onDone: (id: string) => void }) {
  const [name, setName] = useState(`${wf.name} (copy)`), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  return (
    <Modal title="Duplicate workflow" onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(null); try { const r = await api.post<{ workflow: WorkflowBase }>(`/workflows/${wf.id}/duplicate`, { name: name.trim() }); onDone(r.workflow.id); } catch (x) { setErr(errorText(x)); setBusy(false); } }}>
        <p className="text-[13px] text-muted">Copies the saved draft (or live version) into a new draft. Unsaved canvas changes are not copied.</p>
        <Field label="Name of the copy">{(a) => <input {...a} autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {err && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>Duplicate</Button></div>
      </form>
    </Modal>
  );
}
function RenameDialog({ id, taken, onClose, onDone }: { id: string; taken: string[]; onClose: () => void; onDone: (to: string) => void }) {
  const [v, setV] = useState(id), problem = v === id ? null : idProblem(v, taken);
  return (
    <Modal title="Change step id" onClose={onClose}>
      <form noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (v !== id && !problem) onDone(v); }}>
        <p className="text-[13px] text-muted">The id is used in expressions (nodes.{id}.output). Connections, input mappings and conditions that use it are updated.</p>
        <Field label="Id" error={problem ?? undefined}>{(a) => <input {...a} autoFocus maxLength={40} value={v} onChange={(e) => setV(e.target.value)} className="font-mono" />}</Field>
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={v === id || !!problem}>Change id</Button></div>
      </form>
    </Modal>
  );
}
