import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let r: Rig;
beforeAll(async () => { r = await startRig(); });
afterAll(() => stopRig(r));
beforeEach(() => reset(r));

const A = () => api(r);
const node = (id: string, type: string, extra: { config?: object; inputs?: object } = {}) => ({ id, type, name: id, config: extra.config ?? {}, inputs: extra.inputs ?? {}, enabled: true, version: 1, position: { x: 0, y: 0 } });
const edge = (from: string, to: string, fromHandle = "default") => ({ from, fromHandle, to, toHandle: "in" });
const simple = () => ({ nodes: [node("start", "trigger.manual"), node("done", "control.end")], edges: [edge("start", "done")] });
const approvalGraph = () => ({
  nodes: [node("start", "trigger.manual"), node("ask", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Send it?"' } }), node("yes", "control.end"), node("no", "control.end"), node("late", "control.end")],
  edges: [edge("start", "ask"), edge("ask", "yes", "approved"), edge("ask", "no", "rejected"), edge("ask", "late", "timeout")],
});
const call = (who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: object) => A().call(method, url, { token: who.token, org: who.orgId, body });
async function workflow(who: Who, name = `wf-${randomUUID().slice(0, 6)}`, graph: object = simple(), publish = true) {
  const c = await call(who, "POST", "/v1/workflows", { name, graph });
  expect(c.statusCode, c.body).toBe(201);
  const id = c.json().workflow.id as string;
  if (publish) { const p = await call(who, "POST", `/v1/workflows/${id}/publish`); expect(p.statusCode, p.body).toBe(200); }
  return id;
}
async function team() {
  const owner = await A().signup("Olive"), manager = await A().addMember(owner, "manager", "Manny"), supervisor = await A().addMember(owner, "supervisor", "Sam"), worker = await A().addMember(owner, "worker", "Wally");
  return { owner, manager, supervisor, worker };
}

describe("authentication and authorization", () => {
  it("every route refuses an anonymous caller, and a caller who names no company", async () => {
    const owner = await A().signup("Olive"), id = await workflow(owner);
    const routes: [string, string][] = [["GET", "/v1/workflows"], ["POST", "/v1/workflows"], ["GET", `/v1/workflows/${id}`], ["POST", `/v1/workflows/${id}/publish`], ["POST", `/v1/workflows/${id}/executions`], ["GET", "/v1/executions"], ["GET", "/v1/approvals"],
      ["GET", "/v1/queue"], ["GET", "/v1/workers"], ["GET", "/v1/flow-events"], ["GET", "/v1/audit-logs"], ["GET", "/v1/automation-analytics"], ["GET", "/v1/workflow-templates"], ["POST", "/v1/workflows/validate"]];
    for (const [m, u] of routes) {
      expect((await A().call(m as "GET", u)).statusCode, `${m} ${u} anonymous`).toBe(401);
      expect((await A().call(m as "GET", u, { token: owner.token })).statusCode, `${m} ${u} without X-Org-Id`).toBe(401);
    }
  });
  it("gives each role only what it needs", async () => {
    const { owner, manager, supervisor, worker } = await team(), id = await workflow(owner);
    const status = async (who: Who, m: "GET" | "POST", u: string, b?: object) => (await call(who, m, u, b)).statusCode;
    // a worker has no automation access at all
    for (const [m, u] of [["GET", "/v1/workflows"], ["GET", "/v1/executions"], ["GET", "/v1/queue"], ["GET", "/v1/workers"], ["GET", "/v1/approvals"], ["GET", "/v1/audit-logs"]] as const) expect(await status(worker, m, u), `worker ${u}`).toBe(403);
    expect(await status(worker, "POST", `/v1/workflows/${id}/executions`, {})).toBe(403);
    // a supervisor can look and answer approvals assigned to them, but cannot change or run anything
    expect(await status(supervisor, "GET", "/v1/workflows")).toBe(200);
    expect(await status(supervisor, "GET", "/v1/approvals")).toBe(200);
    for (const [u, b] of [["/v1/workflows", { name: "x" }], [`/v1/workflows/${id}/publish`, {}], [`/v1/workflows/${id}/executions`, {}], ["/v1/workflow-templates", { name: "t", graph: simple() }]] as const) expect(await status(supervisor, "POST", u, b), `supervisor ${u}`).toBe(403);
    expect(await status(supervisor, "GET", "/v1/queue")).toBe(403);
    // a manager runs the automation but does not see the audit trail of the company or touch credentials
    expect(await status(manager, "POST", `/v1/workflows/${id}/executions`, {})).toBe(202);
    expect(await status(manager, "GET", "/v1/queue")).toBe(200);
    expect(await status(manager, "GET", "/v1/audit-logs")).toBe(403);
    // the owner can do everything
    expect(await status(owner, "GET", "/v1/audit-logs")).toBe(200);
  });
  it("does not accept a company id from the request", async () => {
    const a = await A().signup("Alice"), b = await A().signup("Bruno");
    const res = await call(a, "POST", "/v1/workflows", { name: "mine", orgId: b.orgId });
    expect(res.statusCode).toBe(400);
    const sneaky = await A().call("GET", "/v1/workflows", { token: a.token, org: b.orgId });     // naming another company in the header is not membership
    expect(sneaky.statusCode).toBe(403);
    expect((await call(a, "GET", `/v1/workflows?orgId=${b.orgId}`)).statusCode).toBe(400);
  });
});

describe("tenant separation", () => {
  it("one company cannot see, change or run another company's workflows, executions, approvals or templates", async () => {
    const a = await A().signup("Alice"), b = await A().signup("Bruno");
    const wf = await workflow(a, "alpha-flow", approvalGraph());
    const run = await call(a, "POST", `/v1/workflows/${wf}/executions`, {});
    const exId = run.json().executionId as string;
    const approval = (await call(a, "GET", "/v1/approvals")).json().items[0];
    const tpl = (await call(a, "POST", "/v1/workflow-templates", { name: "alpha-tpl", graph: simple() })).json().id as string;

    expect((await call(b, "GET", "/v1/workflows")).json().items).toEqual([]);
    for (const [m, u, body] of [
      ["GET", `/v1/workflows/${wf}`], ["PATCH", `/v1/workflows/${wf}`, { name: "hijack" }], ["GET", `/v1/workflows/${wf}/versions`], ["GET", `/v1/workflows/${wf}/versions/1`], ["PUT", `/v1/workflows/${wf}/draft`, { graph: simple() }],
      ["POST", `/v1/workflows/${wf}/publish`], ["POST", `/v1/workflows/${wf}/pause`], ["POST", `/v1/workflows/${wf}/archive`], ["POST", `/v1/workflows/${wf}/executions`, {}], ["POST", `/v1/workflows/${wf}/validate`],
      ["GET", `/v1/executions/${exId}`], ["GET", `/v1/executions/${exId}/logs`], ["GET", `/v1/executions/${exId}/nodes/ask`], ["POST", `/v1/executions/${exId}/cancel`, {}], ["POST", `/v1/executions/${exId}/replay`, {}],
      ["GET", `/v1/approvals/${approval.id}`], ["POST", `/v1/approvals/${approval.id}/decision`, { outcome: "approved" }],
      ["GET", `/v1/workflow-templates/${tpl}`], ["DELETE", `/v1/workflow-templates/${tpl}`], ["POST", `/v1/workflow-templates/${tpl}/instantiate`, { name: "stolen" }],
    ] as [("GET" | "POST" | "PUT" | "PATCH" | "DELETE"), string, object?][]) {
      const res = await call(b, m, u, body);
      expect(res.statusCode, `${m} ${u} as another company`).toBe(404);
    }
    const audits = JSON.stringify((await call(b, "GET", "/v1/audit-logs?limit=100")).json());
    expect(audits).not.toContain(wf); expect(audits).not.toContain(exId); expect(audits).not.toContain("alpha");
    for (const u of ["/v1/executions", "/v1/approvals", "/v1/queue/jobs", "/v1/flow-events", "/v1/workflow-templates"]) {
      const j = (await call(b, "GET", u)).json();
      expect((j.items ?? []).length, `${u} lists nothing of another company`).toBe(0);
    }
    const q = (await call(b, "GET", "/v1/queue")).json();
    expect(q.jobs).toEqual({}); expect(q.executions).toEqual({}); expect(q.pendingApprovals).toBe(0);
    const an = (await call(b, "GET", "/v1/automation-analytics")).json();
    expect(an.executions.total).toBe(0);
    // and nothing of the above changed company A's data
    expect((await call(a, "GET", `/v1/workflows/${wf}`)).json()).toMatchObject({ name: "alpha-flow", status: "ACTIVE" });
    expect((await call(a, "GET", `/v1/executions/${exId}`)).json().status).toBe("WAITING_APPROVAL");
  });
});

describe("validation and errors", () => {
  it("answers bad input with 400 and a problem body, never a crash", async () => {
    const owner = await A().signup("Olive");
    const bad: [string, "GET" | "POST" | "PUT", string, object?][] = [
      ["not a uuid", "GET", "/v1/workflows/nope"], ["unknown field", "POST", "/v1/workflows", { name: "x", surprise: 1 }], ["empty name", "POST", "/v1/workflows", { name: "  " }],
      ["limit zero", "GET", "/v1/workflows?limit=0"], ["limit too big", "GET", "/v1/workflows?limit=101"], ["unknown status", "GET", "/v1/executions?status=WRONG"], ["bad date", "GET", "/v1/executions?from=yesterday"],
      ["bad cursor", "GET", "/v1/workflows?cursor=!!!"], ["unknown query", "GET", "/v1/workflows?foo=bar"], ["malformed graph", "POST", "/v1/workflows/validate", { graph: { nodes: [], edges: [] } }],
      ["template needs graph or workflow", "POST", "/v1/workflow-templates", { name: "t" }], ["decision value", "POST", `/v1/approvals/${randomUUID()}/decision`, { outcome: "maybe" }], ["bad period", "GET", "/v1/automation-analytics?from=2027-02-01T00:00:00Z&to=2027-01-01T00:00:00Z"],
    ];
    for (const [what, m, u, body] of bad) {
      const res = await call(owner, m, u, body);
      expect(res.statusCode, `${what}: ${res.body}`).toBe(400);
      expect(res.headers["content-type"]).toContain("application/problem+json");
    }
    expect((await call(owner, "GET", `/v1/workflows/${randomUUID()}`)).statusCode).toBe(404);
    expect((await call(owner, "POST", "/v1/workflows/validate", { graph: { nodes: [node("a", "no.such.node")], edges: [] } })).json().ok).toBe(false);
  });
  it("refuses to publish a workflow that does not pass validation, and says why", async () => {
    const owner = await A().signup("Olive");
    const id = await workflow(owner, "broken", { nodes: [node("start", "trigger.manual"), node("lonely", "control.end")], edges: [] }, false);
    const v = await call(owner, "POST", `/v1/workflows/${id}/validate`);
    expect(v.json()).toMatchObject({ ok: false, status: "DRAFT" });
    const p = await call(owner, "POST", `/v1/workflows/${id}/publish`);
    expect(p.statusCode).toBe(422);
    expect(p.json().errors.length).toBeGreaterThan(0);
    expect((await call(owner, "GET", `/v1/workflows/${id}`)).json()).toMatchObject({ status: "DRAFT", activeVersionNo: null });
  });
  it("refuses a duplicate workflow name with 409", async () => {
    const owner = await A().signup("Olive");
    await workflow(owner, "same", simple(), false);
    expect((await call(owner, "POST", "/v1/workflows", { name: "same" })).statusCode).toBe(409);
  });
});

describe("pagination and filtering", () => {
  it("pages through a list without repeating or skipping, and filters narrow it", async () => {
    const owner = await A().signup("Olive");
    for (let i = 0; i < 5; i++) await workflow(owner, `flow-${i}`, simple(), i % 2 === 0);
    const seen: string[] = []; let cursor: string | null = null, pages = 0;
    do {
      const res = await call(owner, "GET", `/v1/workflows?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      expect(res.statusCode).toBe(200);
      const j = res.json(); expect(j.items.length).toBeLessThanOrEqual(2);
      seen.push(...j.items.map((w: { name: string }) => w.name)); cursor = j.nextCursor; pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(5); expect(new Set(seen).size).toBe(5);
    expect((await call(owner, "GET", "/v1/workflows?status=ACTIVE")).json().items).toHaveLength(3);
    expect((await call(owner, "GET", "/v1/workflows?status=DRAFT")).json().items).toHaveLength(2);
    expect((await call(owner, "GET", "/v1/workflows?q=FLOW-3")).json().items.map((w: { name: string }) => w.name)).toEqual(["flow-3"]);
  });
  it("pages and filters executions by workflow, status, trigger and time", async () => {
    const owner = await A().signup("Olive"), w1 = await workflow(owner, "one"), w2 = await workflow(owner, "two");
    for (let i = 0; i < 3; i++) await call(owner, "POST", `/v1/workflows/${w1}/executions`, { requestId: `r${i}` });
    await call(owner, "POST", `/v1/workflows/${w2}/executions`, { requestId: "x" });
    const all = (await call(owner, "GET", "/v1/executions?limit=3")).json();
    expect(all.items).toHaveLength(3); expect(all.nextCursor).toBeTruthy();
    const rest = (await call(owner, "GET", `/v1/executions?limit=3&cursor=${all.nextCursor}`)).json();
    expect(rest.items).toHaveLength(1); expect(rest.nextCursor).toBeNull();
    expect((await call(owner, "GET", `/v1/executions?workflowId=${w1}`)).json().items).toHaveLength(3);
    expect((await call(owner, "GET", `/v1/workflows/${w2}/executions`)).json().items).toHaveLength(1);
    expect((await call(owner, "GET", "/v1/executions?status=COMPLETED&triggerKind=MANUAL")).json().items).toHaveLength(4);
    expect((await call(owner, "GET", "/v1/executions?triggerKind=WEBHOOK")).json().items).toHaveLength(0);
    expect((await call(owner, "GET", "/v1/executions?from=2999-01-01T00:00:00Z")).json().items).toHaveLength(0);
  });
});

describe("workflow lifecycle", () => {
  it("create, edit the draft, publish, change it, publish again, compare, restore, pause, resume, archive", async () => {
    const owner = await A().signup("Olive");
    const created = (await call(owner, "POST", "/v1/workflows", { name: "lifecycle", description: "first", graph: simple() })).json();
    const id = created.workflow.id as string;
    expect(created.workflow).toMatchObject({ status: "DRAFT", draftVersionNo: 1, activeVersionNo: null, description: "first" });

    const pub = await call(owner, "POST", `/v1/workflows/${id}/publish`);
    expect(pub.json()).toMatchObject({ versionNo: 1, workflow: { status: "ACTIVE", activeVersionNo: 1 } });
    expect(pub.json().triggers).toHaveLength(1);
    expect((await call(owner, "POST", `/v1/workflows/${id}/publish`)).statusCode).toBe(409);        // no draft to publish

    // version 1 is frozen: editing starts version 2
    expect((await call(owner, "POST", `/v1/workflows/${id}/draft`)).json()).toMatchObject({ versionNo: 2, status: "DRAFT" });
    const g2 = { nodes: [node("start", "trigger.manual"), node("wait", "control.wait", { config: { ms: 5000 } }), node("done", "control.end")], edges: [edge("start", "wait"), edge("wait", "done")] };
    const saved = await call(owner, "PUT", `/v1/workflows/${id}/draft`, { graph: g2, changeNote: "add a pause" });
    expect(saved.json()).toMatchObject({ versionNo: 2, status: "DRAFT", issues: [] });
    expect((await call(owner, "GET", `/v1/workflows/${id}/versions/1`)).json().graph.nodes).toHaveLength(2);
    expect((await call(owner, "POST", `/v1/workflows/${id}/publish`)).json()).toMatchObject({ versionNo: 2 });

    const versions = (await call(owner, "GET", `/v1/workflows/${id}/versions`)).json();
    expect(versions.map((v: { versionNo: number; active: boolean }) => [v.versionNo, v.active])).toEqual([[2, true], [1, false]]);
    const diff = (await call(owner, "GET", `/v1/workflows/${id}/versions/compare?from=1&to=2`)).json();
    expect(JSON.stringify(diff)).toContain("wait");
    expect((await call(owner, "GET", `/v1/workflows/${id}/versions/9`)).statusCode).toBe(404);

    const restored = await call(owner, "POST", `/v1/workflows/${id}/versions/1/restore`);
    expect(restored.json()).toMatchObject({ versionNo: 3, status: "DRAFT" });
    expect((await call(owner, "POST", `/v1/workflows/${id}/publish`)).json().versionNo).toBe(3);

    const upd = await call(owner, "PATCH", `/v1/workflows/${id}`, { name: "renamed", description: null });
    expect(upd.json()).toMatchObject({ name: "renamed", description: null });

    expect((await call(owner, "POST", `/v1/workflows/${id}/resume`)).statusCode).toBe(409);       // already active
    expect((await call(owner, "POST", `/v1/workflows/${id}/pause`)).json().status).toBe("PAUSED");
    expect((await call(owner, "POST", `/v1/workflows/${id}/pause`)).statusCode).toBe(409);
    expect((await call(owner, "POST", `/v1/workflows/${id}/executions`, {})).statusCode).toBe(409);  // a paused workflow does not start
    expect((await call(owner, "POST", `/v1/workflows/${id}/resume`)).json().status).toBe("ACTIVE");
    expect((await call(owner, "POST", `/v1/workflows/${id}/executions`, {})).statusCode).toBe(202);

    expect((await call(owner, "POST", `/v1/workflows/${id}/archive`)).json().status).toBe("ARCHIVED");
    expect((await call(owner, "PUT", `/v1/workflows/${id}/draft`, { graph: simple() })).statusCode).toBe(409);
    expect((await call(owner, "POST", `/v1/workflows/${id}/executions`, {})).statusCode).toBe(409);
    expect((await call(owner, "GET", "/v1/workflows")).json().items).toHaveLength(0);
    expect((await call(owner, "GET", "/v1/workflows?includeArchived=true")).json().items).toHaveLength(1);
    const trig = (await call(owner, "GET", `/v1/flow-triggers?workflowId=${id}&enabled=true`)).json().items;
    expect(trig).toEqual([]);                                                                       // archiving switched its triggers off
    const actions = (await call(owner, "GET", "/v1/audit-logs?entity=workflow&limit=100")).json().items.map((l: { action: string }) => l.action);
    expect(actions).toEqual(expect.arrayContaining(["workflow.create", "workflow.publish", "workflow.pause", "workflow.resume", "workflow.archive", "workflow.update", "workflow.restore", "workflow.draft_save"]));
  });
  it("a webhook secret is shown once at publish, and only to someone who may manage integrations", async () => {
    const { owner, manager } = await team();
    const hook = { nodes: [node("start", "trigger.webhook"), node("done", "control.end")], edges: [edge("start", "done")] };
    const o = await workflow(owner, "hook-owner", hook, false), m = await workflow(manager, "hook-manager", hook, false);
    const po = (await call(owner, "POST", `/v1/workflows/${o}/publish`)).json().triggers[0], pm = (await call(manager, "POST", `/v1/workflows/${m}/publish`)).json().triggers[0];
    expect(po.webhook.secret).toMatch(/^whsec_/); expect(po.webhook.url).toMatch(/\/v1\/webhooks\//);
    expect(pm.webhook.secretHidden).toBe(true); expect(pm.webhook.secret).toBeUndefined();
    expect((await call(manager, "POST", `/v1/flow-triggers/${pm.id}/rotate-secret`, {})).statusCode).toBe(403);
    expect((await call(owner, "POST", `/v1/flow-triggers/${pm.id}/rotate-secret`, {})).json().secret).toMatch(/^whsec_/);
    expect(JSON.stringify((await call(owner, "GET", "/v1/flow-triggers")).json())).not.toContain("whsec_");
  });
});

describe("execution control and history", () => {
  it("starts a run, records every node, and starting twice with the same request id makes one run", async () => {
    const owner = await A().signup("Olive"), id = await workflow(owner);
    const a = await call(owner, "POST", `/v1/workflows/${id}/executions`, { payload: { note: "hi" }, requestId: "req-1" }), b = await call(owner, "POST", `/v1/workflows/${id}/executions`, { requestId: "req-1" });
    expect(a.statusCode).toBe(202); expect(a.json()).toMatchObject({ status: "COMPLETED", duplicate: false });
    expect(b.json()).toMatchObject({ executionId: a.json().executionId, duplicate: true });
    const ex = (await call(owner, "GET", `/v1/executions/${a.json().executionId}`)).json();
    expect(ex).toMatchObject({ workflowId: id, versionNo: 1, status: "COMPLETED", triggerKind: "MANUAL", shadow: false, startedBy: owner.userId });
    expect(ex.nodes.map((n: { id: string; status: string }) => [n.id, n.status])).toEqual([["start", "COMPLETED"], ["done", "COMPLETED"]]);
    const node = (await call(owner, "GET", `/v1/executions/${ex.id}/nodes/start`)).json();
    expect(node).toMatchObject({ id: "start", type: "trigger.manual", status: "COMPLETED" });
    expect((await call(owner, "GET", `/v1/executions/${ex.id}/nodes/ghost`)).statusCode).toBe(404);
    const logs = (await call(owner, "GET", `/v1/executions/${ex.id}/logs?limit=2`)).json();
    expect(logs.items.length).toBeGreaterThan(0); expect(logs.items.length).toBeLessThanOrEqual(2);
    expect((await call(owner, "GET", `/v1/executions/${ex.id}/logs?level=ERROR`)).json().items).toEqual([]);
    expect((await call(owner, "POST", `/v1/workflows/${id}/executions`, { versionNo: 7 })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call(owner, "POST", `/v1/workflows/${id}/executions`, { shadow: true })).json().status).toBe("COMPLETED");
  });
  it("cancel stops a waiting run; cancelling a finished run changes nothing; replay starts a new run and leaves the old one alone", async () => {
    const owner = await A().signup("Olive"), id = await workflow(owner, "approval-flow", approvalGraph());
    const run = (await call(owner, "POST", `/v1/workflows/${id}/executions`, { payload: { n: 1 } })).json();
    expect(run.status).toBe("WAITING_APPROVAL");
    const cancel = await call(owner, "POST", `/v1/executions/${run.executionId}/cancel`, { reason: "not needed" });
    expect(cancel.json()).toMatchObject({ status: "CANCELLED", changed: true });
    expect((await call(owner, "POST", `/v1/executions/${run.executionId}/cancel`, {})).json()).toMatchObject({ status: "CANCELLED", changed: false });
    const again = (await call(owner, "POST", `/v1/executions/${run.executionId}/replay`, {})).json();
    expect(again.executionId).not.toBe(run.executionId); expect(again.replayOf).toBe(run.executionId); expect(again.status).toBe("WAITING_APPROVAL");
    expect((await call(owner, "GET", `/v1/executions/${run.executionId}`)).json().status).toBe("CANCELLED");
    expect((await call(owner, "GET", `/v1/executions/${again.executionId}`)).json().correlationId).toBe(`replay-of:${run.executionId}`);
    const acts = (await call(owner, "GET", "/v1/audit-logs?entity=workflow_execution")).json().items.map((l: { action: string }) => l.action);
    expect(acts).toEqual(expect.arrayContaining(["execution.start", "execution.cancel", "execution.replay"]));
  });
});

describe("approvals", () => {
  it("lists what is assigned to you, hides the rest, and lets only the assigned role decide", async () => {
    const { owner, manager, supervisor } = await team(), id = await workflow(owner, "needs-approval", approvalGraph());
    const run = (await call(owner, "POST", `/v1/workflows/${id}/executions`, {})).json();
    const mine = (await call(manager, "GET", "/v1/approvals?status=PENDING")).json().items;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ executionId: run.executionId, status: "PENDING", title: "Send it?", assigneeRole: "manager", workflowName: "needs-approval" });
    expect((await call(supervisor, "GET", "/v1/approvals")).json().items).toEqual([]);                    // not theirs
    expect((await call(supervisor, "GET", `/v1/approvals/${mine[0].id}`)).statusCode).toBe(404);
    expect((await call(supervisor, "POST", `/v1/approvals/${mine[0].id}/decision`, { outcome: "approved" })).statusCode).toBe(404);
    expect((await call(manager, "GET", "/v1/queue")).json().pendingApprovals).toBe(1);

    const done = await call(manager, "POST", `/v1/approvals/${mine[0].id}/decision`, { outcome: "approved", comment: "ok" });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ status: "APPROVED", decisions: [{ decidedBy: manager.userId, outcome: "approved", comment: "ok" }] });
    expect((await call(manager, "POST", `/v1/approvals/${mine[0].id}/decision`, { outcome: "rejected" })).statusCode).toBe(409);   // already decided
    expect((await call(owner, "GET", `/v1/executions/${run.executionId}/nodes/ask`)).json()).toMatchObject({ output: { decision: "approved", decidedBy: manager.userId } });
    expect((await call(owner, "GET", "/v1/audit-logs?action=approval.decide")).json().items).toHaveLength(1);
  });
  it("a rejection takes the rejected path", async () => {
    const { owner, manager } = await team(), id = await workflow(owner, "reject-me", approvalGraph());
    const run = (await call(owner, "POST", `/v1/workflows/${id}/executions`, {})).json();
    const ap = (await call(manager, "GET", "/v1/approvals")).json().items[0];
    expect((await call(manager, "POST", `/v1/approvals/${ap.id}/decision`, { outcome: "rejected" })).json().status).toBe("REJECTED");
    const nodes = (await call(owner, "GET", `/v1/executions/${run.executionId}`)).json().nodes as { id: string; status: string }[];
    expect(nodes.find((n) => n.id === "no")?.status).not.toBe("SKIPPED");
  });
});

describe("queue, workers, events and analytics come from the database", () => {
  it("queue and jobs reflect real rows of this company only", async () => {
    const owner = await A().signup("Olive"), other = await A().signup("Other");
    const wf = await workflow(owner, "q", approvalGraph());
    const run = (await call(owner, "POST", `/v1/workflows/${wf}/executions`, {})).json();
    const ow = await workflow(other, "oq", approvalGraph()); await call(other, "POST", `/v1/workflows/${ow}/executions`, {});
    await r.prisma.automationJob.create({ data: { orgId: owner.orgId, executionId: run.executionId, kind: "run_node", status: "QUEUED", idempotencyKey: "test-job-1", availableAt: new Date(Date.now() - 5000), payload: { secret: "never shown" } } });
    const q = (await call(owner, "GET", "/v1/queue")).json();
    expect(q.jobs.QUEUED).toBe(1); expect(q.executions.WAITING_APPROVAL).toBe(1); expect(q.pendingApprovals).toBe(1); expect(q.oldestWaitingMs).toBeGreaterThanOrEqual(4000);
    const jobs = (await call(owner, "GET", "/v1/queue/jobs?status=QUEUED")).json();
    expect(jobs.items).toHaveLength(1); expect(JSON.stringify(jobs)).not.toContain("never shown");
    expect((await call(owner, "GET", `/v1/queue/jobs?executionId=${randomUUID()}`)).json().items).toEqual([]);
  });
  it("dead letters can be listed and resolved by someone who manages operations, once", async () => {
    const { owner, manager, supervisor } = await team(), wf = await workflow(owner, "dl", approvalGraph());
    const run = (await call(owner, "POST", `/v1/workflows/${wf}/executions`, {})).json();
    const job = await r.prisma.automationJob.create({ data: { orgId: owner.orgId, executionId: run.executionId, status: "DEAD", idempotencyKey: "dead-1" } });
    const dl = await r.prisma.deadLetterJob.create({ data: { orgId: owner.orgId, jobId: job.id, executionId: run.executionId, reason: "gave up", error: "boom" } });
    expect((await call(manager, "GET", "/v1/queue/dead-letters")).json().items.map((d: { id: string }) => d.id)).toEqual([dl.id]);
    expect((await call(manager, "GET", "/v1/queue")).json().unresolvedDeadLetters).toBe(1);
    expect((await call(supervisor, "POST", `/v1/queue/dead-letters/${dl.id}/resolve`, { resolution: "x" })).statusCode).toBe(403);
    expect((await call(manager, "POST", `/v1/queue/dead-letters/${dl.id}/resolve`, { resolution: "retried by hand" })).json()).toEqual({ id: dl.id, resolved: true });
    expect((await call(manager, "POST", `/v1/queue/dead-letters/${dl.id}/resolve`, { resolution: "again" })).statusCode).toBe(404);
    expect((await call(manager, "GET", "/v1/queue/dead-letters")).json().items).toEqual([]);
    expect((await call(manager, "GET", "/v1/queue/dead-letters?resolved=true")).json().items[0]).toMatchObject({ id: dl.id, resolution: expect.stringContaining("retried by hand") });
  });
  it("workers are reported from their heartbeat rows, hiding host details", async () => {
    const owner = await A().signup("Olive");
    await r.prisma.automationWorker.createMany({ data: [
      { id: "w-live", host: "secret-host", pid: 1, status: "RUNNING", concurrency: 4, inFlight: 1, kinds: ["run_node"], lastHeartbeatAt: new Date() },
      { id: "w-silent", host: "other-host", pid: 2, status: "RUNNING", concurrency: 4, inFlight: 0, kinds: ["run_node"], lastHeartbeatAt: new Date(Date.now() - 10 * 60_000) },
    ] });
    const w = (await call(owner, "GET", "/v1/workers")).json();
    expect(w.summary).toEqual({ alive: 1, total: 2, capacity: 4, inFlight: 1 });
    expect(w.items.find((x: { id: string }) => x.id === "w-silent")).toMatchObject({ alive: false, status: "UNRESPONSIVE" });
    expect(JSON.stringify(w)).not.toMatch(/secret-host|other-host/);
  });
  it("events can be browsed with filters, and one event shows what it caused", async () => {
    const owner = await A().signup("Olive"), wf = await workflow(owner, "ev");
    const queued = (await call(owner, "POST", `/v1/workflows/${wf}/run`, { requestId: "e1" })).json();
    const list = (await call(owner, "GET", "/v1/flow-events?type=manual.run&status=RECEIVED")).json();
    expect(list.items).toHaveLength(1); expect(list.items[0].id).toBe(queued.eventId);
    expect((await call(owner, "GET", "/v1/flow-events?type=order.created")).json().items).toEqual([]);
    const one = (await call(owner, "GET", `/v1/flow-events/${queued.eventId}`)).json();
    expect(one).toMatchObject({ id: queued.eventId, type: "manual.run", status: "RECEIVED", deliveries: [] });
    expect((await call(owner, "GET", `/v1/flow-events/${randomUUID()}`)).statusCode).toBe(404);
  });
  it("analytics are counted from real executions, and respect the workflow and period filters", async () => {
    const owner = await A().signup("Olive"), ok = await workflow(owner, "ok"), wait = await workflow(owner, "wait", approvalGraph());
    for (let i = 0; i < 3; i++) await call(owner, "POST", `/v1/workflows/${ok}/executions`, { requestId: `a${i}` });
    const w1 = (await call(owner, "POST", `/v1/workflows/${wait}/executions`, {})).json();
    await call(owner, "POST", `/v1/executions/${w1.executionId}/cancel`, {});
    await call(owner, "POST", `/v1/workflows/${wait}/executions`, { requestId: "w2" });
    const an = (await call(owner, "GET", "/v1/automation-analytics")).json();
    expect(an.executions).toMatchObject({ total: 5, completed: 3, cancelled: 1, waitingApproval: 1, shadow: 0 });
    expect(an.executions.successRate).toBe(1);
    expect(an.perDay).toEqual([{ day: new Date().toISOString().slice(0, 10), total: 5, completed: 3, failed: 0 }]);
    expect(an.topWorkflows.map((w: { name: string; total: number }) => [w.name, w.total])).toEqual([["ok", 3], ["wait", 2]]);
    expect(an.byTrigger).toEqual([{ kind: "MANUAL", total: 5 }]);
    expect(an.approvals).toMatchObject({ total: 2, pending: 1 });
    expect((await call(owner, "GET", `/v1/automation-analytics?workflowId=${ok}`)).json().executions.total).toBe(3);
    expect((await call(owner, "GET", "/v1/automation-analytics?from=2020-01-01T00:00:00Z&to=2020-02-01T00:00:00Z")).json().executions.total).toBe(0);
    expect((await call(owner, "GET", "/v1/automation-analytics?from=2019-01-01T00:00:00Z&to=2021-06-01T00:00:00Z")).statusCode).toBe(400);
  });
});

describe("audit logs", () => {
  it("shows only this company's entries to people who may read them, filtered and paged", async () => {
    const { owner, manager } = await team(), other = await A().signup("Other");
    await workflow(owner, "audited"); await workflow(other, "not-mine");
    const all = (await call(owner, "GET", "/v1/audit-logs?limit=100")).json().items as { orgId?: string; entity: string; action: string; actorUserId: string; id: string }[];
    expect(all.length).toBeGreaterThan(0);
    expect(JSON.stringify(all)).not.toContain("not-mine");
    const first = (await call(owner, "GET", "/v1/audit-logs?limit=1")).json();
    expect(first.items).toHaveLength(1); expect(first.nextCursor).toBeTruthy();
    const next = (await call(owner, "GET", `/v1/audit-logs?limit=1&cursor=${first.nextCursor}`)).json();
    expect(next.items[0].id).not.toBe(first.items[0].id);
    expect((await call(owner, "GET", `/v1/audit-logs?action=workflow.publish&actorUserId=${owner.userId}`)).json().items.every((l: { action: string }) => l.action === "workflow.publish")).toBe(true);
    expect((await call(manager, "GET", "/v1/audit-logs")).statusCode).toBe(403);
  });
});

describe("starter templates", () => {
  it("every built-in one copies into a draft with no errors, laid out so no two steps overlap, and the ones with a schedule publish", async () => {
    const owner = await A().signup("Starter");
    const list = (await call(owner, "GET", "/v1/workflow-templates?limit=100")).json().builtin as { id: string; name: string }[];
    expect(list.map((t) => t.id)).toEqual(expect.arrayContaining(["builtin:overdue-invoice-escalation", "builtin:route-incoming-by-type", "builtin:intake-check-then-approve", "builtin:order-confirmed-notify-system", "builtin:watch-web-address", "builtin:delivery-risk-to-agent"]));
    for (const t of list) {
      const made = await call(owner, "POST", `/v1/workflow-templates/${encodeURIComponent(t.id)}/instantiate`, { name: `Copy of ${t.name}` });
      expect(made.statusCode, `${t.id}: ${made.body}`).toBe(201);
      expect(made.json().issues.filter((i: { level: string }) => i.level === "error"), t.id).toEqual([]);
      const draft = (await call(owner, "GET", `/v1/workflows/${made.json().workflow.id}/versions/1`)).json();
      const places = draft.graph.nodes.map((n: { position: { x: number; y: number } }) => `${n.position.x},${n.position.y}`);
      expect(new Set(places).size, t.id).toBe(places.length);
      if (["builtin:overdue-invoice-escalation", "builtin:watch-web-address", "builtin:order-confirmed-notify-system"].includes(t.id)) {
        const pub = await call(owner, "POST", `/v1/workflows/${made.json().workflow.id}/publish`);
        expect(pub.statusCode, `${t.id}: ${pub.body}`).toBe(200);
      }
    }
  });
});

describe("playing a graph", () => {
  it("shows the path the data takes on a draft that was never published, stores nothing, and refuses a graph that cannot be played", async () => {
    const owner = await A().signup("Player");
    const graph = { nodes: [node("start", "trigger.manual"), node("pick", "data.map_fields", { config: { mapping: { code: "order.code" } }, inputs: { source: "trigger" } }), node("done", "control.end")], edges: [edge("start", "pick"), edge("pick", "done")] };
    const r = await call(owner, "POST", "/v1/workflows/preview", { graph, payload: { order: { code: "PO-7" } } });
    expect(r.statusCode, r.body).toBe(200);
    const out = r.json();
    expect(out.ok).toBe(true);
    expect(out.steps.map((s: { nodeId: string }) => s.nodeId)).toEqual(["start", "pick", "done"]);
    expect(out.steps[1]).toMatchObject({ kind: "computed", output: { code: "PO-7" } });
    expect(out.trigger.source).toBe("yours");
    expect(out.edges.filter((e: { state: string }) => e.state === "fired")).toHaveLength(2);
    // nothing was started or saved
    expect((await call(owner, "GET", "/v1/executions")).json().items).toEqual([]);
    expect((await call(owner, "GET", "/v1/workflows")).json().items).toEqual([]);

    const bad = await call(owner, "POST", "/v1/workflows/preview", { graph: { nodes: [node("start", "trigger.manual"), node("x", "no.such.node")], edges: [edge("start", "x")] } });
    expect(bad.statusCode, bad.body).toBe(200);
    expect(bad.json().ok).toBe(false);
    expect(bad.json().issues.length).toBeGreaterThan(0);
    expect((await call(owner, "POST", "/v1/workflows/preview", { graph, extra: 1 })).statusCode).toBe(400);
    // your own decisions steer an approval; one the server cannot use comes back as a sentence, not a crash
    const ask = { nodes: [node("start", "trigger.manual"), node("ask", "approval.human", { config: { assigneeRole: "manager" }, inputs: { title: '"Send it?"' } }), node("yes", "control.end"), node("no", "control.end"), node("late", "control.end")], edges: [edge("start", "ask"), edge("ask", "yes", "approved"), edge("ask", "no", "rejected"), edge("ask", "late", "timeout")] };
    const declined = (await call(owner, "POST", "/v1/workflows/preview", { graph: ask, decisions: { ask: "rejected" } })).json();
    expect(declined.steps.map((s: { nodeId: string }) => s.nodeId)).toEqual(["start", "ask", "no"]);
    expect(declined.steps[1]).toMatchObject({ overridden: true, ports: ["rejected"] });
    const refused = await call(owner, "POST", "/v1/workflows/preview", { graph: ask, decisions: { start: "approved" } });
    expect(refused.statusCode).toBe(200);
    expect(refused.json()).toMatchObject({ ok: false });
    expect(refused.json().unsupported).toMatch(/not a Human approval/);
    expect((await call(owner, "POST", "/v1/workflows/preview", { graph: ask, decisions: { ask: "maybe" } })).statusCode).toBe(400);
    expect((await A().call("POST", "/v1/workflows/preview", { body: { graph } })).statusCode).toBe(401);
  });
});

describe("templates", () => {
  it("lists built-in and saved templates, saves from a workflow, copies into a draft, and deletes only its own", async () => {
    const owner = await A().signup("Olive"), other = await A().signup("Other");
    const list = (await call(owner, "GET", "/v1/workflow-templates")).json();
    expect(list.builtin.map((t: { id: string }) => t.id)).toEqual(expect.arrayContaining(["builtin:manager-approval-gate", "builtin:order-confirmed-signoff", "builtin:stage-rejection-check"]));
    expect(list.items).toEqual([]);
    expect((await call(owner, "GET", "/v1/workflow-templates?q=stage%20rejection")).json().builtin).toHaveLength(1);

    const built = await call(owner, "POST", "/v1/workflow-templates/builtin:order-confirmed-signoff/instantiate", { name: "From template" });
    expect(built.statusCode, built.body).toBe(201);
    expect(built.json().issues.filter((i: { level: string }) => i.level === "error")).toEqual([]);
    const wfId = built.json().workflow.id as string;
    expect((await call(owner, "POST", `/v1/workflows/${wfId}/publish`)).statusCode).toBe(200);
    expect((await call(owner, "POST", "/v1/workflow-templates/builtin:order-confirmed-signoff/instantiate", { name: "From template" })).statusCode).toBe(409);
    expect((await call(owner, "DELETE", "/v1/workflow-templates/builtin:order-confirmed-signoff")).statusCode).toBe(422);
    expect((await call(owner, "GET", "/v1/workflow-templates/builtin:nope")).statusCode).toBe(404);

    const saved = await call(owner, "POST", "/v1/workflow-templates", { name: "Mine", category: "custom", fromWorkflowId: wfId });
    expect(saved.statusCode, saved.body).toBe(201);
    const tplId = saved.json().id as string;
    expect((await call(owner, "GET", `/v1/workflow-templates/${tplId}`)).json()).toMatchObject({ name: "Mine", source: "organisation", sourceWorkflowId: wfId, sourceVersionNo: 1 });
    expect((await call(owner, "GET", "/v1/workflow-templates?category=custom")).json().items).toHaveLength(1);
    expect((await call(owner, "POST", "/v1/workflow-templates", { name: "Mine", graph: simple() })).statusCode).toBe(409);
    expect((await call(owner, "POST", "/v1/workflow-templates", { name: "bad", graph: { nodes: [{ id: "A" }], edges: [] } })).statusCode).toBe(400);
    expect((await call(other, "GET", `/v1/workflow-templates/${tplId}`)).statusCode).toBe(404);
    expect((await call(other, "DELETE", `/v1/workflow-templates/${tplId}`)).statusCode).toBe(404);
    expect((await call(owner, "DELETE", `/v1/workflow-templates/${tplId}`)).statusCode).toBe(204);
    expect((await call(owner, "GET", `/v1/workflow-templates/${tplId}`)).statusCode).toBe(404);
  });
});

describe("what the dashboard needs: list stats, sorting, duplicate, delete, search", () => {
  it("workflow rows carry the owner, trigger kinds and run statistics, and can be sorted and filtered by trigger", async () => {
    const owner = await A().signup("Olive");
    const hook = { nodes: [node("start", "trigger.webhook"), node("done", "control.end")], edges: [edge("start", "done")] };
    const a = await workflow(owner, "bravo"), b = await workflow(owner, "alpha", hook), c = await workflow(owner, "charlie", simple(), false);
    for (let i = 0; i < 3; i++) await call(owner, "POST", `/v1/workflows/${a}/executions`, { requestId: `s${i}` });
    const list = (await call(owner, "GET", "/v1/workflows?sort=name")).json();
    expect(list.items.map((w: { name: string }) => w.name)).toEqual(["alpha", "bravo", "charlie"]);
    const bravo = list.items.find((w: { name: string }) => w.name === "bravo");
    expect(bravo).toMatchObject({ ownerName: "Olive", triggerKinds: ["MANUAL"], stats: { runs: 3, completed: 3, failed: 0, successRate: 1, lastRunStatus: "COMPLETED" } });
    expect(bravo.stats.lastRunAt).toBeTruthy();
    expect(list.items.find((w: { name: string }) => w.name === "charlie").stats).toMatchObject({ runs: 0, successRate: null, lastRunAt: null });
    expect((await call(owner, "GET", "/v1/workflows?trigger=WEBHOOK")).json().items.map((w: { id: string }) => w.id)).toEqual([b]);
    // name paging: A to Z across pages with no repeats
    const p1 = (await call(owner, "GET", "/v1/workflows?sort=name&limit=2")).json(), p2 = (await call(owner, "GET", `/v1/workflows?sort=name&limit=2&cursor=${p1.nextCursor}`)).json();
    expect([...p1.items, ...p2.items].map((w: { name: string }) => w.name)).toEqual(["alpha", "bravo", "charlie"]); expect(p2.nextCursor).toBeNull();
    expect((await call(owner, "GET", "/v1/workflows?sort=updated&limit=1")).json().items).toHaveLength(1);
    expect((await call(owner, "GET", "/v1/workflows?sort=oldest")).statusCode).toBe(400);
    void c;
  });
  it("duplicates a workflow's graph under a new name, and refuses a taken name", async () => {
    const { owner, supervisor } = await team(), id = await workflow(owner, "original", approvalGraph());
    expect((await call(supervisor, "POST", `/v1/workflows/${id}/duplicate`, { name: "x" })).statusCode).toBe(403);
    const dup = await call(owner, "POST", `/v1/workflows/${id}/duplicate`, { name: "original (copy)" });
    expect(dup.statusCode, dup.body).toBe(201);
    expect(dup.json().workflow).toMatchObject({ name: "original (copy)", status: "DRAFT" });
    const copy = (await call(owner, "GET", `/v1/workflows/${dup.json().workflow.id}/versions/1`)).json();
    expect(copy.graph.nodes.map((n: { id: string }) => n.id).sort()).toEqual(["ask", "late", "no", "start", "yes"]);
    expect((await call(owner, "POST", `/v1/workflows/${id}/duplicate`, { name: "original (copy)" })).statusCode).toBe(409);
    expect((await call(owner, "POST", `/v1/workflows/${id}/duplicate`, { name: "" })).statusCode).toBe(400);
    expect((await call(await A().signup("Other"), "POST", `/v1/workflows/${id}/duplicate`, { name: "stolen" })).statusCode).toBe(404);
  });
  it("deletes a workflow that was never published, and refuses one that was published", async () => {
    const { owner, manager, supervisor } = await team(), fresh = await workflow(owner, "fresh", simple(), false), used = await workflow(owner, "used");
    await call(owner, "POST", `/v1/workflows/${used}/executions`, {});
    const published = await workflow(owner, "published-never-run");
    expect((await call(owner, "DELETE", `/v1/workflows/${published}`)).statusCode).toBe(409);
    expect((await call(supervisor, "DELETE", `/v1/workflows/${fresh}`)).statusCode).toBe(403);
    expect((await call(await A().signup("Other"), "DELETE", `/v1/workflows/${fresh}`)).statusCode).toBe(404);
    expect((await call(owner, "DELETE", `/v1/workflows/${used}`)).statusCode).toBe(409);
    expect((await call(manager, "DELETE", `/v1/workflows/${fresh}`)).statusCode).toBe(204);
    expect((await call(owner, "GET", `/v1/workflows/${fresh}`)).statusCode).toBe(404);
    expect((await call(owner, "GET", `/v1/workflows/${used}`)).statusCode).toBe(200);
    expect((await call(owner, "GET", "/v1/audit-logs?action=workflow.delete")).json().items).toHaveLength(1);
    // a draft that was never published can be deleted too, and its name is free again
    const draft = await workflow(owner, "draft-only", simple(), false);
    expect((await call(owner, "DELETE", `/v1/workflows/${draft}`)).statusCode).toBe(204);
    expect((await call(owner, "POST", "/v1/workflows", { name: "draft-only" })).statusCode).toBe(201);
  });
  it("searches executions by workflow name or full id, and analytics count workflows by status", async () => {
    const owner = await A().signup("Olive"), a = await workflow(owner, "Invoice follow-up"), b = await workflow(owner, "Stock check"), paused = await workflow(owner, "Sleepy");
    await workflow(owner, "Just a draft", simple(), false);
    await call(owner, "POST", `/v1/workflows/${paused}/pause`);
    const r1 = (await call(owner, "POST", `/v1/workflows/${a}/executions`, {})).json(); await call(owner, "POST", `/v1/workflows/${b}/executions`, {});
    expect((await call(owner, "GET", "/v1/executions?q=invoice")).json().items.map((e: { id: string }) => e.id)).toEqual([r1.executionId]);
    expect((await call(owner, "GET", `/v1/executions?q=${r1.executionId}`)).json().items.map((e: { id: string }) => e.id)).toEqual([r1.executionId]);
    expect((await call(owner, "GET", "/v1/executions?q=nothing-like-this")).json().items).toEqual([]);
    expect((await call(owner, "GET", "/v1/automation-analytics")).json().workflows).toEqual({ total: 4, draft: 1, active: 2, paused: 1, archived: 0 });
  });
});

describe("node catalog for the editor", () => {
  it("lists runnable node types with config schemas, to anyone who can read workflows, and a worker gets 403", async () => {
    const owner = await A().signup("Nadia");
    const res = (await call(owner, "GET", "/v1/node-types")).json();
    const types = res.items.map((n: { type: string }) => n.type);
    expect(types).toEqual(expect.arrayContaining(["trigger.manual", "control.branch", "control.switch", "approval.human", "data.filter", "net.http_get", "net.http_send", "quality.rejection_rate"]));
    expect(res.items.every((n: { runnable: boolean }) => n.runnable)).toBe(true);
    const filter = res.items.find((n: { type: string }) => n.type === "data.filter");
    expect(filter.configSchema.properties.op.enum).toContain("gt");
    expect(filter.inputs).toEqual(["in"]);
    expect((await A().call("GET", "/v1/node-types", {})).statusCode).toBe(401);
  });
});
