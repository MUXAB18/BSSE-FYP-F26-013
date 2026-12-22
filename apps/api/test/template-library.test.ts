import { randomUUID } from "node:crypto";
import { tenantClient } from "@exora/db";
import { LIBRARY_TEMPLATES } from "@exora/workflow";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, reset, startRig, stopRig, type Rig, type Who } from "./helpers";

let r: Rig;
beforeAll(async () => { r = await startRig(); });
afterAll(() => stopRig(r));
beforeEach(() => reset(r));

const A = () => api(r);
const call = (who: Who, method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: object) => A().call(method, url, { token: who.token, org: who.orgId, body });
const enc = (id: string) => encodeURIComponent(id);
const URL = "https://hooks.example.org/exora";
async function team() {
  const owner = await A().signup("Olive"), manager = await A().addMember(owner, "manager", "Manny"), supervisor = await A().addMember(owner, "supervisor", "Sam");
  return { owner, manager, supervisor };
}
const settings = (t: (typeof LIBRARY_TEMPLATES)[number]) => Object.fromEntries(t.params.filter((p) => p.required).map((p) => [p.key, p.sample]));

describe("the template library API", () => {
  it("lists the 26 library templates with their categories, and filters them", async () => {
    const { owner, supervisor } = await team();
    const all = (await call(owner, "GET", "/v1/workflow-templates")).json();
    expect(all.library).toHaveLength(26);
    expect(all.libraryCategories.map((c: { id: string }) => c.id)).toEqual(["order_management", "production", "evidence", "delivery", "compliance", "finance", "reporting"]);
    expect(all.library[0]).toMatchObject({ id: "library:new-order-processing", name: "New order processing", category: "order_management", source: "library", version: 1, requiredParams: 0 });
    expect(all.builtin.length).toBeGreaterThan(0);                               // the older starters are still there
    const fin = (await call(owner, "GET", "/v1/workflow-templates?category=finance")).json();
    expect(fin.library.map((t: { name: string }) => t.name)).toEqual(["Milestone invoice draft", "Overdue payment reminder", "Payment status reconciliation reminder"]);
    const q = (await call(owner, "GET", "/v1/workflow-templates?q=invoice")).json();
    expect(q.library.map((t: { id: string }) => t.id)).toContain("library:milestone-invoice-draft");
    const sup = await call(supervisor, "GET", "/v1/workflow-templates");
    expect(sup.statusCode).toBe(200);                                             // reading templates needs only workflows.read
  });

  it("shows everything a person needs before installing: settings, permissions, approvals, failure handling, risks, version, documentation", async () => {
    const { owner } = await team();
    const t = (await call(owner, "GET", `/v1/workflow-templates/${enc("library:milestone-invoice-draft")}`)).json();
    expect(t).toMatchObject({ id: "library:milestone-invoice-draft", name: "Milestone invoice draft", category: "finance", source: "library", version: 1 });
    expect(t.params.map((p: { key: string }) => p.key)).toEqual(["label", "percent", "dueDays", "assignee", "waitHours"]);
    expect(t.permissions).toMatchObject({ steps: ["orders.read", "orders.write"], install: ["orders.read", "orders.write", "workflows.write"], publish: ["orders.read", "orders.write", "workflows.publish"] });
    expect(t.approvalSteps).toEqual([{ nodeId: "confirm", name: "Owner approves the draft", role: "owner", waitHours: 48, onTimeout: "reject" }]);
    expect(t.risks.map((x: { kind: string }) => x.kind)).toEqual(["financial_document", "business_record"]);
    expect(t.approvals.length).toBeGreaterThan(0); expect(t.failureHandling.length).toBeGreaterThan(0); expect(t.documentation).toContain("What it does not do");
    expect(t.graph.nodes.length).toBeGreaterThan(4);
    expect((await call(owner, "GET", `/v1/workflow-templates/${enc("library:nope")}`)).statusCode).toBe(404);
  });
});

describe("installing a library template", () => {
  it("makes an editable draft with the settings written in, and starts nothing", async () => {
    const { owner } = await team();
    const res = await call(owner, "POST", `/v1/workflow-templates/${enc("library:milestone-invoice-draft")}/install`, { name: "Deposit invoices", config: { label: "Advance", percent: 40, dueDays: 30 } });
    expect(res.statusCode, res.body).toBe(201);
    const out = res.json();
    expect(out.workflow).toMatchObject({ name: "Deposit invoices", status: "DRAFT" });
    expect(out.workflow.activeVersionId ?? null).toBeNull();
    expect(out).toMatchObject({ missing: [], incomplete: false, requiresConfirmation: true, template: { id: "library:milestone-invoice-draft", version: 1 } });
    expect(out.applied).toEqual(expect.arrayContaining(["label", "percent", "dueDays"]));
    expect(out.issues.filter((i: { level: string }) => i.level === "error")).toEqual([]);
    expect(out.risks.map((x: { kind: string }) => x.kind)).toEqual(["financial_document", "business_record"]);
    const v = (await call(owner, "GET", `/v1/workflows/${out.workflow.id}/versions/1`)).json();
    expect(v).toMatchObject({ versionNo: 1, status: "DRAFT", changeNote: 'Installed from library template "Milestone invoice draft" v1' });
    expect(v.graph.nodes.find((n: { id: string }) => n.id === "create").inputs.label).toBe('"Advance"');
    expect(v.graph.nodes.find((n: { id: string }) => n.id === "create").inputs.amountMinor).toContain("* 40 / 100");
    // editable like any workflow: the draft can be changed and saved again
    const edited = await call(owner, "PUT", `/v1/workflows/${out.workflow.id}/draft`, { graph: v.graph, changeNote: "No change" });
    expect(edited.statusCode, edited.body).toBeLessThan(300);
    expect((await call(owner, "GET", "/v1/executions")).json().items).toEqual([]);
    const audit = await tenantClient(r.prisma, owner.orgId).auditLog.findMany({ where: { action: "template.install" } });
    expect(audit).toHaveLength(1); expect(audit[0]!.meta).toMatchObject({ templateId: "library:milestone-invoice-draft", templateVersion: 1 });
  });

  it("saves a draft with what is still missing named, and that draft cannot be published", async () => {
    const { owner } = await team();
    const res = await call(owner, "POST", `/v1/workflow-templates/${enc("library:buyer-approval-request")}/install`, { name: "Buyer sign-off" });
    expect(res.statusCode, res.body).toBe(201);
    const out = res.json();
    expect(out).toMatchObject({ missing: ["url"], incomplete: true });
    expect(out.issues.some((i: { level: string }) => i.level === "error")).toBe(true);
    const tried = await call(owner, "POST", `/v1/workflows/${out.workflow.id}/publish`, { confirm: true });
    expect(tried.statusCode, tried.body).toBe(422);
    expect((await call(owner, "GET", `/v1/workflows/${out.workflow.id}`)).json().status).toBe("DRAFT");
    // giving the address later, in the builder, fixes it: the same install with the setting is complete
    const full = await call(owner, "POST", `/v1/workflow-templates/${enc("library:buyer-approval-request")}/install`, { name: "Buyer sign-off 2", config: { url: URL } });
    expect(full.json()).toMatchObject({ missing: [], incomplete: false });
  });

  it("refuses settings that are the wrong kind of value and creates nothing", async () => {
    const { owner } = await team();
    const bad = await call(owner, "POST", `/v1/workflow-templates/${enc("library:buyer-approval-request")}/install`, { name: "Bad", config: { url: "http://insecure.example.org/x", waitHours: 0, nonsense: 1 } });
    expect(bad.statusCode, bad.body).toBe(422);
    expect(bad.json().errors).toEqual(expect.arrayContaining([expect.stringContaining("url:"), expect.stringContaining("waitHours:"), expect.stringContaining("nonsense:")]));
    expect((await call(owner, "GET", "/v1/workflows")).json().items).toEqual([]);
    expect((await call(owner, "POST", `/v1/workflow-templates/${enc("library:buyer-approval-request")}/install`, { name: "x", config: { url: { not: "text" } } })).statusCode).toBe(400);
    expect((await call(owner, "POST", `/v1/workflow-templates/${enc("library:nope")}/install`, { name: "x" })).statusCode).toBe(404);
  });

  it("checks the person may use every step before it creates anything", async () => {
    const { owner, manager, supervisor } = await team();
    // sending to a web address needs integrations.manage, which a manager does not have
    const m = await call(manager, "POST", `/v1/workflow-templates/${enc("library:buyer-approval-request")}/install`, { name: "Nope", config: { url: URL } });
    expect(m.statusCode, m.body).toBe(403);
    expect(m.json().title).toContain("integrations.manage"); expect(m.json().errors).toContain("integrations.manage");
    // the same manager may install one that needs only what a manager has
    expect((await call(manager, "POST", `/v1/workflow-templates/${enc("library:milestone-invoice-draft")}/install`, { name: "Manager's invoices" })).statusCode).toBe(201);
    // a supervisor cannot write workflows at all
    expect((await call(supervisor, "POST", `/v1/workflow-templates/${enc("library:new-order-processing")}/install`, { name: "Sam's" })).statusCode).toBe(403);
    expect((await call(owner, "GET", "/v1/workflows")).json().items.map((w: { name: string }) => w.name)).toEqual(["Manager's invoices"]);
    expect((await call(owner, "POST", `/v1/workflow-templates/${enc("library:buyer-approval-request")}/install`, { name: "Owner's", config: { url: URL } })).statusCode).toBe(201);
  });

  it("will not reuse a name", async () => {
    const { owner } = await team();
    const once = await call(owner, "POST", `/v1/workflow-templates/${enc("library:weekly-exporter-report")}/install`, { name: "Weekly" });
    expect(once.statusCode).toBe(201);
    expect((await call(owner, "POST", `/v1/workflow-templates/${enc("library:weekly-exporter-report")}/install`, { name: "Weekly" })).statusCode).toBe(409);
  });

  it("the older instantiate route installs a library template the same careful way", async () => {
    const { owner } = await team();
    const res = await call(owner, "POST", `/v1/workflow-templates/${enc("library:vendor-performance-report")}/instantiate`, { name: "Vendor report" });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ missing: ["vendorId"], incomplete: true, workflow: { status: "DRAFT" } });
  });
});

describe("going live needs an explicit yes", () => {
  it("a template that could reach a buyer, change a record or create a financial document is published only with confirm", async () => {
    const { owner } = await team();
    const out = (await call(owner, "POST", `/v1/workflow-templates/${enc("library:milestone-invoice-draft")}/install`, { name: "Deposits" })).json();
    const id = out.workflow.id as string;
    const no = await call(owner, "POST", `/v1/workflows/${id}/publish`);
    expect(no.statusCode, no.body).toBe(409);
    expect(no.json()).toMatchObject({ issues: { code: "confirmation_required", template: "library:milestone-invoice-draft", risks: ["financial_document", "business_record"] } });
    expect(no.json().errors.join(" ")).toContain("financial document");
    expect((await call(owner, "GET", `/v1/workflows/${id}`)).json().status).toBe("DRAFT");
    expect((await call(owner, "POST", `/v1/workflows/${id}/publish`, { confirm: false })).statusCode).toBe(409);
    const yes = await call(owner, "POST", `/v1/workflows/${id}/publish`, { confirm: true });
    expect(yes.statusCode, yes.body).toBe(200);
    expect((await call(owner, "GET", `/v1/workflows/${id}`)).json().status).toBe("ACTIVE");
  });
  it("a template with nothing to confirm publishes as any workflow does, and ordinary workflows are unaffected", async () => {
    const { owner } = await team();
    const safe = (await call(owner, "POST", `/v1/workflow-templates/${enc("library:daily-production-summary")}/install`, { name: "Summary" })).json();
    expect(safe.requiresConfirmation).toBe(false);
    expect((await call(owner, "POST", `/v1/workflows/${safe.workflow.id}/publish`)).statusCode).toBe(200);
    const plain = (await call(owner, "POST", "/v1/workflows", { name: "Plain", graph: { nodes: [{ id: "start", type: "trigger.manual", name: "s", config: {}, inputs: {}, enabled: true, version: 1, position: { x: 0, y: 0 } }, { id: "done", type: "control.end", name: "d", config: {}, inputs: {}, enabled: true, version: 1, position: { x: 0, y: 0 } }], edges: [{ from: "start", fromHandle: "default", to: "done", toHandle: "in" }] } })).json();
    expect((await call(owner, "POST", `/v1/workflows/${plain.workflow.id}/publish`)).statusCode).toBe(200);
  });
  it("a copy that someone saves under another workflow is still checked: the record of where a draft came from stays with it", async () => {
    const { owner } = await team();
    const out = (await call(owner, "POST", `/v1/workflow-templates/${enc("library:overdue-payment-reminder")}/install`, { name: "Reminders" })).json();
    const edited = await call(owner, "PUT", `/v1/workflows/${out.workflow.id}/draft`, { graph: (await call(owner, "GET", `/v1/workflows/${out.workflow.id}/versions/1`)).json().graph, changeNote: "Tweaked" });
    expect(edited.statusCode, edited.body).toBeLessThan(300);
    expect((await call(owner, "POST", `/v1/workflows/${out.workflow.id}/publish`)).statusCode).toBe(409);
  });
});

describe("every library template, installed", () => {
  it("installs all 26 through the API as drafts, valid with their settings, none active, nothing started", async () => {
    const { owner } = await team();
    for (const t of LIBRARY_TEMPLATES) {
      const res = await call(owner, "POST", `/v1/workflow-templates/${enc(t.id)}/install`, { name: `Library: ${t.name}`, config: settings(t) });
      expect(res.statusCode, `${t.name}: ${res.body}`).toBe(201);
      const out = res.json();
      expect(out.workflow.status, t.name).toBe("DRAFT");
      expect(out.incomplete, `${t.name}: ${JSON.stringify(out.issues)}`).toBe(false);
      expect(out.requiresConfirmation, t.name).toBe(t.risks.length > 0);
    }
    const list = (await call(owner, "GET", "/v1/workflows?limit=100")).json().items;
    expect(list).toHaveLength(26);
    expect(list.every((w: { status: string }) => w.status === "DRAFT")).toBe(true);
    expect((await call(owner, "GET", "/v1/executions")).json().items).toEqual([]);
    expect((await call(owner, "GET", "/v1/flow-triggers")).json().items).toEqual([]);
  });

  it("can be tested on paper straight after installing, before anything is published", async () => {
    const { owner } = await team();
    for (const slug of ["milestone-invoice-draft", "buyer-approval-request", "chat-to-order-draft", "overdue-payment-reminder", "production-delay-alert"]) {
      const t = LIBRARY_TEMPLATES.find((x) => x.id === `library:${slug}`)!;
      const out = (await call(owner, "POST", `/v1/workflow-templates/${enc(t.id)}/install`, { name: `T ${slug}`, config: settings(t) })).json();
      const graph = (await call(owner, "GET", `/v1/workflows/${out.workflow.id}/versions/1`)).json().graph;
      const play = await call(owner, "POST", "/v1/workflows/preview", { graph, ...(t.testPayload ? { payload: t.testPayload } : {}) });
      expect(play.statusCode, `${slug}: ${play.body}`).toBe(200);
      expect(play.json().ok, `${slug}: ${play.body}`).toBe(true);
      expect(play.json().steps.length).toBeGreaterThan(1);
      expect((await call(owner, "GET", `/v1/workflows/${out.workflow.id}`)).json().status).toBe("DRAFT");
    }
    expect((await call(owner, "GET", "/v1/executions")).json().items).toEqual([]);
  });

  it("keeps a company's installs to that company", async () => {
    const a = await A().signup("Alpha"), b = await A().signup("Beta");
    const made = (await call(a, "POST", `/v1/workflow-templates/${enc("library:weekly-exporter-report")}/install`, { name: "Alpha weekly" })).json();
    expect((await call(b, "GET", "/v1/workflows")).json().items).toEqual([]);
    expect((await call(b, "GET", `/v1/workflows/${made.workflow.id}`)).statusCode).toBe(404);
    expect((await call(b, "POST", `/v1/workflows/${made.workflow.id}/publish`)).statusCode).toBe(404);
    void randomUUID;
  });
});
