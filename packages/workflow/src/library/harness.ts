import { advance, begin, resolveInputs, type Command, type ExecState } from "../interpret";
import { compilePlan, type Plan } from "../plan";
import { loadRegistries } from "../registries";
import type { BusinessPorts } from "../connectors/types";
import { applyConfig } from "./index";
import type { LibraryTemplate } from "./types";

/**
 * Runs a library template on paper with the real engine rules: the interpreter routes, every expression is worked out as it would be at run time,
 * pure steps and the business connectors run their real code against fake business services, and a person's answers are scripted.
 * Only the web request is replaced (it records what would have been sent).
 */
export interface World {
  orders: Record<string, unknown>[];
  progress: Record<string, unknown> | null;
  outstanding: Record<string, unknown>[];
  invoices: Record<string, unknown>[];
  vendor: Record<string, unknown> | null;
  vendorJobs: Record<string, unknown>[];
  customerChannels: string[];
  lot: Record<string, unknown> | null;
}
export const ORDER_ID = "3d6a1f0e-6f0b-4c1c-8a55-0a5f3c2b9e11", CUSTOMER_ID = "9b2d7a40-1c3e-4f6a-b0d1-7e8f9a0b1c22", INVOICE_ID = "c41e5b77-2a90-4d3b-9f10-6a7b8c9d0e33", VENDOR_ID = "0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a";
export const baseOrder = { id: ORDER_ID, code: "EX-2027-0042", status: "confirmed", customerId: CUSTOMER_ID, customerName: "Acme GmbH", buyerPoNo: "PO-77", requestedShipDate: "2027-02-01", promisedShipDate: "2027-02-10", currency: "EUR", totalAmountMinor: 1_000_000, createdAt: "2026-12-01T00:00:00.000Z", lines: [] };
export const world = (over: Partial<World> = {}): World => ({
  orders: [baseOrder], progress: { order: { id: ORDER_ID, code: baseOrder.code, status: "in_production" }, lots: 2, stagesTotal: 6, stagesDone: 3, stages: [] }, outstanding: [], invoices: [],
  vendor: { id: VENDOR_ID, displayName: "Star Stitching", capabilities: ["stitching"], status: "active", createdAt: "2026-01-01T00:00:00.000Z" }, vendorJobs: [], customerChannels: ["email", "whatsapp"], lot: { lotId: "l1", lotNo: 1, quantity: 100, status: "in_progress", orderId: ORDER_ID, orderCode: baseOrder.code, lineDescription: "Shirts" }, ...over,
});

export interface Call { service: string; args: unknown }
export function fakePorts(w: World, calls: Call[]): BusinessPorts {
  const rec = <T>(service: string, args: unknown, value: T): T => { calls.push({ service, args }); return value; };
  const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, ...extra });
  const ports: BusinessPorts = {
    orders: { get: async (_o, ref) => rec("orders.get", ref, w.orders.find((x) => x.id === ref.id || x.code === ref.code) ?? null), list: async (_o, q) => rec("orders.list", q, w.orders.filter((x) => !q.status || x.status === q.status)) },
    customers: { get: async (_o, id) => rec("customers.get", id, { id, name: "Acme GmbH", reportMode: "approve_first", createdAt: "2026-01-01T00:00:00.000Z", channels: w.customerChannels.map((channel) => ({ channel, enabled: true })) }) },
    production: { progress: async (_o, ref) => rec("production.progress", ref, w.progress), outstanding: async (_o, q) => rec("production.outstanding", q, w.outstanding), lotByQr: async (_o, token) => rec("production.lotByQr", token, w.lot) },
    vendors: { get: async (_o, id) => rec("vendors.get", id, w.vendor) },
    invoices: {
      list: async (_o, q) => rec("invoices.list", q, w.invoices.filter((i) => !q.status || i.status === q.status)),
      get: async (_o, id) => rec("invoices.get", id, w.invoices.find((i) => i.id === id) ?? null),
      createDraft: async (_a, i, key) => rec("invoices.createDraft", { ...i, key }, row("new-invoice", { ...i, status: "draft" })),
      recordReminder: async (_a, id, key) => rec("invoices.recordReminder", { id, key }, row(id, { reminders: [{ at: "now" }] })),
    },
    approvals: { request: async (_a, i, key) => rec("approvals.request", { ...i, key }, row("ap-1")), status: async (_o, id) => rec("approvals.status", id, row(id, { status: "pending" })) },
    agents: {
      request: async (_a, i, key) => rec("agents.request", { ...i, key }, row("run-1", { agentId: i.agentId, status: "queued" })),
      get: async (_a, id) => rec("agents.get", id, row(id)),
    },
    delivery: {
      affected: async (_o, q) => rec("delivery.affected", q, []),
      recalculate: async (_a, i, key) => rec("delivery.recalculate", { ...i, key }, { count: 0, truncated: false, failed: 0, reviewCount: 0, reviewPredictionIds: [], items: [] }),
      requestReview: async (_a, i, key) => rec("delivery.requestReview", { ...i, key }, { count: 0, items: [] }),
      publishUpdate: async (_a, i, key) => rec("delivery.publishUpdate", { ...i, key }, { published: false, replay: false, deliveries: [] }),
    },
    reports: { list: async (_o, q) => rec("reports.list", q, []) },
    deliveries: { list: async (_o, q) => rec("deliveries.list", q, []) },
  };
  return ports;
}
// vendor jobs, customers' channels and the vendor list are answered from the world by the helpers below, which patch the generic fakes
export function patchedPorts(w: World, calls: Call[]): BusinessPorts {
  const p = fakePorts(w, calls);
  const outstanding = p.production.outstanding;
  p.production.outstanding = async (o, q) => (q.vendorId ? (calls.push({ service: "production.outstanding", args: q }), w.vendorJobs) : outstanding(o, q));
  return p;
}

export interface RunOptions {
  trigger: unknown;
  config?: Record<string, unknown>;
  /** What a person answers when asked, by step id (default: approved). */
  decisions?: Record<string, "approved" | "rejected" | "timeout">;
  world?: World;
  /** Steps that fail when they run. */
  fail?: string[];
  now?: Date;
  shadow?: boolean;
  /** Settings given for required fields when a test does not care about them. */
  fill?: boolean;
}
export interface Sent { node: string; url: string; body: unknown }
export interface RunResult { outcome: "success" | "failure"; ran: string[]; inputs: Record<string, Record<string, unknown>>; state: ExecState; status: ExecState["status"]; end: (id: string) => string; ended: string[]; calls: Call[]; sent: Sent[]; plan: Plan; outputs: Record<string, unknown> }

let registries: Awaited<ReturnType<typeof loadRegistries>> | null = null;
const worldHolder: { w: World; calls: Call[] } = { w: world(), calls: [] };

export async function registriesWithPorts() {
  if (!registries) {
    const ports = new Proxy({} as BusinessPorts, { get: (_t, k) => (patchedPorts(worldHolder.w, worldHolder.calls) as never)[k as never] });
    registries = await loadRegistries([], () => undefined, ports);
  }
  return registries;
}

export async function simulate(t: LibraryTemplate, o: RunOptions): Promise<RunResult> {
  const { defs, impls } = await registriesWithPorts();
  const w = o.world ?? world(), calls: Call[] = [];
  worldHolder.w = w; worldHolder.calls = calls;
  const cfg = applyConfig(t, o.config ?? {});
  if (cfg.errors.length) throw new Error(`Settings refused: ${JSON.stringify(cfg.errors)}`);
  const compiled = compilePlan(cfg.graph, defs, { mayUse: () => true });
  if (!compiled.ok) throw new Error(`Does not compile: ${JSON.stringify(compiled.issues.filter((i) => i.level === "error"))}`);
  const plan = compiled.plan, now = o.now ?? new Date("2027-01-10T12:00:00.000Z");
  const entry = plan.entries[0]!, first = begin(plan, entry, o.trigger as never);
  let state: ExecState = first.state;
  const ran: string[] = [], inputs: RunResult["inputs"] = {}, sent: Sent[] = [];
  const queue = first.commands.filter((c): c is Extract<Command, { kind: "run_node" }> => c.kind === "run_node").map((c) => c.nodeId);
  while (queue.length) {
    const id = queue.shift()!, node = plan.nodes[id]!;
    if (node.category === "trigger") continue;
    const input = resolveInputs(plan, state, id, { now });
    inputs[id] = input;
    if (!node.type.startsWith("control.")) ran.push(id);
    state = advance(plan, state, { type: "node_started", nodeId: id }).state;
    let ev: Parameters<typeof advance>[2];
    if (node.type === "approval.human") {
      const d = o.decisions?.[id] ?? "approved";
      ev = { type: "node_succeeded", nodeId: id, output: { decision: d, decidedBy: "tester" } as never, ports: [d] };
    } else if (node.execution === "engine") {
      ev = { type: "node_succeeded", nodeId: id };
    } else if (o.fail?.includes(id)) {
      ev = { type: "node_failed", nodeId: id, error: "boom" };
    } else if (node.type === "net.http_send" || node.type === "net.http_get") {
      sent.push({ node: id, url: String(node.config.url), body: (input as { body?: unknown }).body });
      ev = { type: "node_succeeded", nodeId: id, output: { status: 200, ok: true, truncated: false } as never };
    } else {
      const outputs: Record<string, unknown> = {};
      for (const [nid, n] of Object.entries(state.nodes)) if (n.status === "succeeded") outputs[nid] = n.output;
      const ctx = {
        orgId: "org-1", executionId: "ex-1", workflowId: "wf-1", workflowVersion: 1, correlationId: "c-1", trigger: { kind: "MANUAL", nodeId: entry, payload: null }, outputs,
        permissions: { userId: "user-1", has: () => true }, nodeId: id, attempt: 1, shadow: o.shadow ?? false, now, signal: new AbortController().signal, idempotencyKey: `ex-1:${id}`, log: () => undefined,
      };
      try {
        const out = await impls.get(node.type)!.execute(ctx as never, input as never, node.config as never);
        ev = { type: "node_succeeded", nodeId: id, output: (out as { output: never }).output, ...((out as { port?: string }).port ? { ports: [(out as { port: string }).port] } : {}) };
      } catch (e) { ev = { type: "node_failed", nodeId: id, error: (e as Error).message }; }
    }
    const res = advance(plan, state, ev, { now });
    state = res.state;
    for (const c of res.commands) if (c.kind === "run_node") queue.push(c.nodeId);
  }
  const ended = Object.entries(state.nodes).filter(([id, n]) => plan.nodes[id]!.type === "control.end" && n.status === "succeeded").map(([id]) => id);
  const outputs: Record<string, unknown> = {};
  for (const [nid, n] of Object.entries(state.nodes)) if (n.status === "succeeded") outputs[nid] = n.output;
  const outcome = ended.some((id) => plan.nodes[id]!.config.outcome === "failure") || state.status === "failed" ? "failure" : "success";
  return { outcome, ran, inputs, state, status: state.status, end: (id) => state.nodes[id]!.status, ended, calls, sent, plan, outputs };
}
