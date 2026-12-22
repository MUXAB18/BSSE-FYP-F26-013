"use client";

import { Search } from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";
import { Field } from "@/components/ui";
import { duration, titleCase } from "@/lib/automation/format";
import { roleCan } from "@/lib/automation/permissions";
import type { CatalogNode, Issue, SchemaDto } from "@/lib/automation/types";
import { groupOf, LIBRARY_GROUPS, upstreamIds, type FlowEdge, type FlowNode } from "./model";
import { formFields, missingRequired, readValue, showValue, type FormField, type JsonSchema } from "./schema-form";

export const DRAG_TYPE = "application/x-exora-node";

/** Left panel: every node type the server has registered and can run, searchable, by group. Click or drag to add. */
export function Library({ catalog, onAdd, disabled }: { catalog: CatalogNode[]; onAdd: (type: string) => void; disabled: boolean }) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return LIBRARY_GROUPS.map((g) => ({ g, items: catalog.filter((n) => n.runnable && groupOf(n.type, n.category) === g && (!needle || `${n.name} ${n.description} ${n.type}`.toLowerCase().includes(needle))) })).filter((x) => x.items.length);
  }, [catalog, q]);
  const start = (e: DragEvent, type: string) => { e.dataTransfer.setData(DRAG_TYPE, type); e.dataTransfer.effectAllowed = "move"; };
  return (
    <aside aria-label="Node library" className="flex h-full min-h-0 flex-col">
      <label className="relative m-3 mb-2 block">
        <span className="sr-only">Search nodes</span>
        <Search size={14} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
        <input id="node-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search nodes  ( / )" className="field field-soft w-full pl-8" />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {!catalog.length && <p className="text-[13px] text-muted">No node types were returned.</p>}
        {catalog.length > 0 && !groups.length && <p className="text-[13px] text-muted">Nothing matches “{q}”.</p>}
        {groups.map(({ g, items }) => (
          <section key={g} className="mb-3">
            <h3 className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-muted">{g}</h3>
            <ul className="space-y-1">
              {items.map((n) => (
                <li key={n.type}>
                  <button type="button" draggable={!disabled} disabled={disabled} onDragStart={(e) => start(e, n.type)} onClick={() => onAdd(n.type)} title={n.description}
                    className="w-full rounded-lg bg-sunken px-3 py-2 text-left text-[13px] hover:bg-sunken/70 disabled:opacity-50">
                    <span className="block font-medium">{n.name}</span>
                    <span className="block truncate text-[12px] text-muted">{n.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {catalog.some((n) => !n.runnable) && <p className="text-[12px] text-muted">{catalog.filter((n) => !n.runnable).length} registered type(s) are hidden because this server cannot run them.</p>}
      </div>
    </aside>
  );
}

const schemaText = (s: SchemaDto): string => (s.kind === "array" ? `list of ${schemaText(s.items)}` : s.kind === "object" ? "object" : s.kind);

/** Fields of an object schema, flattened one level, for input mappings and output references. */
function fieldsOfSchema(s: SchemaDto): { name: string; type: string; required: boolean; description?: string }[] {
  return s.kind === "object" ? Object.entries(s.fields).map(([name, f]) => ({ name, type: schemaText(f.schema), required: f.required, description: f.description })) : [];
}

export interface InspectorProps {
  node: FlowNode; catalog: CatalogNode | undefined; nodes: FlowNode[]; edges: FlowEdge[]; catalogByType: Map<string, CatalogNode>; issues: Issue[]; role: string | null;
  readOnly: boolean; eventTopics: string[];
  onChange: (patch: (d: FlowNode["data"]) => FlowNode["data"], coalesceKey: string) => void; onRename: (id: string) => void;
  onDuplicate: () => void; onDelete: () => void;
}

/** Right panel for a selected node: its real config schema, input mappings, output references, limits and problems. */
export function NodeInspector(p: InspectorProps) {
  const { node, catalog: def, readOnly } = p, d = node.data;
  const fields = useMemo(() => formFields(def?.configSchema as JsonSchema | undefined), [def]);
  const [cfgErrors, setCfgErrors] = useState<Record<string, string>>({});
  const missing = missingRequired(fields, d.config);
  const upstream = useMemo(() => upstreamIds(node.id, p.edges).map((id) => p.nodes.find((n) => n.id === id)).filter((n): n is FlowNode => !!n), [node.id, p.edges, p.nodes]);
  const refs = useMemo(() => {
    const out: string[] = ["trigger"];
    for (const u of upstream) { const ud = p.catalogByType.get(u.data.nodeType); out.push(`nodes.${u.id}.output`); if (ud) for (const f of fieldsOfSchema(ud.outputSchema)) out.push(`nodes.${u.id}.output.${f.name}`); }
    return out;
  }, [upstream, p.catalogByType]);
  const inputFields = def ? fieldsOfSchema(def.inputSchema) : [];
  const outFields = def ? fieldsOfSchema(def.outputSchema) : [];
  const mine = p.issues.filter((i) => i.nodeId === node.id);
  const perm = def?.permission ?? null;
  const lacks = perm !== null && !roleCan(p.role, perm as never);

  const setConfig = (f: FormField, raw: string | boolean) => {
    const r = readValue(f.control, raw);
    setCfgErrors((e) => { const n = { ...e }; if (r.error) n[f.key] = r.error; else delete n[f.key]; return n; });
    if (r.error) return;
    p.onChange((x) => { const c = { ...x.config }; if (r.value === undefined) delete c[f.key]; else c[f.key] = r.value; return { ...x, config: c }; }, `cfg:${node.id}:${f.key}`);
  };

  return (
    <aside aria-label="Node settings" className="flex h-full min-h-0 flex-col">
      <div className="border-b border-line px-4 py-3">
        <p className="text-[12px] text-muted">{def ? def.name : "Unknown node type"} · <code className="font-mono">{d.nodeType}</code> v{d.version}</p>
        <p className="mt-0.5 text-[12px] text-muted">{def?.description}</p>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {!def && <p role="alert" className="rounded-field bg-danger-soft px-3 py-2 text-[13px] text-danger-ink">This server has no node type “{d.nodeType}”. The workflow cannot be published until it is replaced or removed.</p>}
        {mine.length > 0 && (
          <ul aria-label="Problems with this node" className="space-y-1">
            {mine.map((i, k) => <li key={k} className={`rounded-field px-3 py-1.5 text-[13px] ${i.level === "error" ? "bg-danger-soft text-danger-ink" : "bg-warn-soft text-warn-ink"}`}>{i.message}</li>)}
          </ul>
        )}
        {lacks && <p className="rounded-field bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">This step needs the “{perm}” permission when it runs. Your role does not have it, so you cannot start runs that use it yourself.</p>}
        {def && def.sideEffect !== "none" && <p className="rounded-field bg-info-soft px-3 py-2 text-[13px] text-info-ink">This step {def.sideEffect === "external" ? "reaches outside Exora" : def.sideEffect === "write" ? "changes data" : "reads data"}. Rehearsal runs skip real outside effects.</p>}

        <section className="space-y-3">
          <Field label="Name">{(a) => <input {...a} value={d.name} disabled={readOnly} maxLength={120} onChange={(e) => p.onChange((x) => ({ ...x, name: e.target.value }), `name:${node.id}`)} />}</Field>
          <div>
            <span className="text-[13px] font-medium">Id</span>
            <p className="mt-0.5 flex items-center gap-2"><code className="font-mono text-[13px]">{node.id}</code>{!readOnly && <button type="button" className="text-[12px] font-semibold hover:underline" onClick={() => p.onRename(node.id)}>Change</button>}</p>
            <p className="text-[12px] text-muted">Used in expressions as nodes.{node.id}.output</p>
          </div>
          <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={d.enabled} disabled={readOnly} onChange={(e) => p.onChange((x) => ({ ...x, enabled: e.target.checked }), `enabled:${node.id}`)} />Switched on <span className="text-[12px] text-muted">(off: skipped, and what depends on it is skipped too)</span></label>
        </section>

        <section aria-labelledby="cfg-h" className="space-y-3">
          <h3 id="cfg-h" className="text-[13px] font-semibold">Settings</h3>
          {fields.length === 0 && <p className="text-[13px] text-muted">This step has no settings.</p>}
          {missing.length > 0 && <p className="text-[12px] text-warn-ink">Still needed: {missing.join(", ")}</p>}
          {fields.map((f) => {
            const v = d.config[f.key], err = cfgErrors[f.key];
            const id = `cfg-${node.id}-${f.key}`, common = { id, disabled: readOnly, "aria-invalid": err ? true : undefined, "aria-describedby": `${id}-h` };
            return (
              <div key={f.key}>
                <label htmlFor={id} className="text-[13px] font-medium">{f.label}{f.required ? <span className="text-danger" aria-label="required"> *</span> : <span className="text-[12px] font-normal text-muted"> (optional)</span>}</label>
                {f.control.kind === "enum" && <select {...common} className="field mt-1 w-full" value={String(v ?? f.default ?? "")} onChange={(e) => setConfig(f, e.target.value)}>{!f.required && <option value="">Not set</option>}{f.control.options.map((o) => <option key={o} value={o}>{titleCase(o)}</option>)}</select>}
                {f.control.kind === "text" && <><input {...common} type="text" list={f.key === "topic" ? "event-topics" : undefined} className="field mt-1 w-full" maxLength={f.control.maxLength} value={showValue(f.control, v)} placeholder={f.default !== undefined ? String(f.default) : undefined} onChange={(e) => setConfig(f, e.target.value)} />{f.key === "topic" && <datalist id="event-topics">{p.eventTopics.map((t) => <option key={t} value={t} />)}</datalist>}</>}
                {f.control.kind === "number" && <input {...common} type="number" inputMode="numeric" className="field mt-1 w-full" min={f.control.min} max={f.control.max} step={f.control.integer ? 1 : "any"} defaultValue={showValue(f.control, v)} key={`${node.id}-${f.key}-${String(v)}`} placeholder={f.default !== undefined ? String(f.default) : undefined} onChange={(e) => setConfig(f, e.target.value)} />}
                {f.control.kind === "boolean" && <p className="mt-1"><input {...common} type="checkbox" checked={v === true} onChange={(e) => setConfig(f, e.target.checked)} /></p>}
                {(f.control.kind === "lines") && <textarea {...common} rows={3} className="field mt-1 w-full font-mono text-[13px]" defaultValue={showValue(f.control, v)} key={`${node.id}-${f.key}`} placeholder="One per line" onBlur={(e) => setConfig(f, e.target.value)} />}
                {(f.control.kind === "record" || f.control.kind === "json") && <textarea {...common} rows={4} className="field mt-1 w-full font-mono text-[13px]" defaultValue={showValue(f.control, v)} key={`${node.id}-${f.key}-${JSON.stringify(v)}`} spellCheck={false} onBlur={(e) => setConfig(f, e.target.value)} />}
                <p id={`${id}-h`} className={`mt-0.5 text-[12px] ${err ? "text-danger-ink" : "text-muted"}`} role={err ? "alert" : undefined}>{err ?? f.description ?? (f.control.kind === "json" ? "JSON. Checked by the server when you validate." : f.control.kind === "record" ? 'JSON object, e.g. {"name": "value"}' : "")}</p>
              </div>
            );
          })}
        </section>

        {inputFields.length > 0 && (
          <section aria-labelledby="in-h" className="space-y-3">
            <h3 id="in-h" className="text-[13px] font-semibold">Input mappings</h3>
            <p className="text-[12px] text-muted">Each input is an expression over what ran before this step.</p>
            {inputFields.map((f) => {
              const id = `in-${node.id}-${f.name}`;
              return (
                <div key={f.name}>
                  <label htmlFor={id} className="text-[13px] font-medium">{f.name}{f.required ? <span className="text-danger" aria-label="required"> *</span> : <span className="text-[12px] font-normal text-muted"> (optional)</span>} <span className="text-[12px] font-normal text-muted">{f.type}</span></label>
                  <input id={id} list={`${id}-refs`} className="field mt-1 w-full font-mono text-[13px]" disabled={readOnly} value={d.inputs[f.name] ?? ""} maxLength={500} placeholder="e.g. trigger.data.items" onChange={(e) => p.onChange((x) => { const i = { ...x.inputs }; if (e.target.value) i[f.name] = e.target.value; else delete i[f.name]; return { ...x, inputs: i }; }, `in:${node.id}:${f.name}`)} />
                  <datalist id={`${id}-refs`}>{refs.map((r) => <option key={r} value={r} />)}</datalist>
                  {f.description && <p className="mt-0.5 text-[12px] text-muted">{f.description}</p>}
                </div>
              );
            })}
          </section>
        )}

        {def && (
          <section aria-labelledby="out-h" className="space-y-1.5">
            <h3 id="out-h" className="text-[13px] font-semibold">Output references</h3>
            {def.outputDependsOnConfig && <p className="text-[12px] text-muted">Depends on the settings above; checked by the server.</p>}
            {outFields.length === 0 ? <p className="text-[12px] text-muted">{def.outputSchema.kind === "any" ? "Output is not known until it runs: nodes.%id%.output" .replace("%id%", node.id) : "No fields."}</p> : (
              <ul className="space-y-1">{outFields.map((f) => <li key={f.name} className="rounded-field bg-sunken px-2.5 py-1.5 text-[12px]"><code className="font-mono">nodes.{node.id}.output.{f.name}</code> <span className="text-muted">{f.type}{f.description ? ` · ${f.description}` : ""}</span></li>)}</ul>
            )}
            {def.outputs.length > 1 && <p className="text-[12px] text-muted">Exits: {def.outputs.join(", ")}</p>}
          </section>
        )}

        {def && (
          <section aria-labelledby="lim-h" className="space-y-1">
            <h3 id="lim-h" className="text-[13px] font-semibold">Limits set by the node type</h3>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-muted">Timeout</dt><dd>{duration(def.timeoutMs)}</dd>
              <dt className="text-muted">Tries</dt><dd>{def.retry.maxAttempts <= 1 ? "Once, no retry" : `${def.retry.maxAttempts}, ${def.retry.backoff} wait from ${duration(def.retry.initialMs)}`}</dd>
              <dt className="text-muted">Effect</dt><dd>{titleCase(def.sideEffect)}</dd>
              <dt className="text-muted">Permission</dt><dd>{perm ?? "None needed"}</dd>
            </dl>
            {def.connector && (
              <div className="rounded-field bg-sunken px-3 py-2 text-[12px]">
                <p><b>{def.connector.effect === "write" ? "Changes business data" : "Reads business data"}</b> through {def.connector.backedBy}.</p>
                <p className="mt-0.5 text-muted">{def.connector.idempotency}{def.connector.maxItems ? ` Returns at most ${def.connector.maxItems} items.` : ""}</p>
                {def.requiresApproval && <p className="mt-1 font-semibold text-warn-ink">Needs an approved Human approval earlier on every path. The server refuses to publish otherwise.</p>}
              </div>
            )}
            <p className="text-[12px] text-muted">Timeout and retry belong to the node type, not to a single workflow, so they are shown here but not editable.</p>
          </section>
        )}
      </div>
      {!readOnly && (
        <div className="flex gap-2 border-t border-line px-4 py-3">
          <button type="button" onClick={p.onDuplicate} className="rounded-full bg-sunken px-3 py-1.5 text-[13px] font-semibold hover:bg-sunken/70">Duplicate</button>
          <button type="button" onClick={p.onDelete} className="rounded-full bg-danger-soft px-3 py-1.5 text-[13px] font-semibold text-danger-ink">Delete</button>
        </div>
      )}
    </aside>
  );
}

export function EdgeInspector({ edge, readOnly, onChange, onDelete }: { edge: FlowEdge; readOnly: boolean; onChange: (condition: string) => void; onDelete: () => void }) {
  return (
    <aside aria-label="Connection settings" className="flex h-full min-h-0 flex-col">
      <div className="border-b border-line px-4 py-3"><p className="text-[13px] font-semibold">Connection</p><p className="text-[12px] text-muted"><code className="font-mono">{edge.source}.{edge.sourceHandle}</code> → <code className="font-mono">{edge.target}.{edge.targetHandle}</code></p></div>
      <div className="flex-1 space-y-3 px-4 py-4">
        <Field label="Only follow when (optional)" hint="An expression over trigger and nodes.<id>.output. Leave empty to always follow.">{(a) => <input {...a} className="field w-full font-mono text-[13px]" disabled={readOnly} maxLength={500} value={edge.data?.condition ?? ""} onChange={(e) => onChange(e.target.value)} />}</Field>
      </div>
      {!readOnly && <div className="border-t border-line px-4 py-3"><button type="button" onClick={onDelete} className="rounded-full bg-danger-soft px-3 py-1.5 text-[13px] font-semibold text-danger-ink">Delete connection</button></div>}
    </aside>
  );
}
