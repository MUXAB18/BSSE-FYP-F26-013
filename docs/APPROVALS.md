# Approval center (Chunk 11, ADR-034)

A person is asked to decide something about one business record. **A decision changes the request, never the record.** Whoever asked (a person, a rule or a workflow) acts on the `approval.decided` event through the service that owns the record, so every business rule still runs. The center never edits an order, invoice or report.

Code: `apps/api/src/approvals.service.ts` (all rules), `approvals.controller.ts` (routes), `packages/shared/src/approvals.ts` (kinds, schemas, which role may approve what). Tables: `approval_requests`, `approval_events` (append-only). Tests: `apps/api/test/approvals.test.ts`.

## 1. What a request holds

| Field | Meaning |
|---|---|
| `entityType` + `entityId` | The record: order, customer, report, invoice, lot_stage, progress_event or workflow. Checked to exist in the caller's company. |
| `kind` | The request type (table below). Each kind is about certain record types only. |
| `action` (+ `title`, `summary`, `payload`) | What happens if approved, in the requester's words; parameters to review (a new date, an amount). Shown, never executed. |
| `requesterUserId`, `source`, `sourceRef` | Who asked. A request from a rule or a workflow has no requester (`source` = `rule` / `workflow`, `sourceRef` = rule id / execution id), so the person who switched the rule on can still answer it. |
| `assigneeUserId` or `assigneeRole` | The reviewer: a named person, or a role (supervisor, manager, owner). Default by kind. |
| `status` | `pending`, `approved`, `rejected`, `changes_requested`, `expired`, `cancelled`. |
| `evidence` | Up to 10 references (`file`, `record`, `link`, `note`): ids and links, never file content. |
| `createdAt`, `expiresAt`, `decidedAt`, `decidedBy`, `decisionComment` | Times, who decided, and why. |
| history | `GET /v1/approval-requests/:id` returns every step (`approval_events`): created, approved, rejected, changes_requested, resubmitted, reassigned, escalated, expired, cancelled, commented. Never edited or deleted (a database trigger refuses). |

| Kind | About | Default reviewer | The reviewer's role must also hold |
|---|---|---|---|
| `order_creation`, `order_change`, `delivery_date_change` | order | manager | orders.write |
| `buyer_approval` | customer, order, report | manager | reports.approve |
| `evidence_verification` | progress_event, lot_stage | supervisor | progress.record |
| `ai_buyer_message`, `generated_report` | report (and customer for AI messages) | manager | reports.approve |
| `invoice_generation` | order, invoice | manager | payments.receipt |
| `high_risk_action` | workflow, order, invoice, customer | owner | approvals.manage |

## 2. Who may do what

Routes need a permission; the service then applies the finer rules and answers **404 for a request you may not see**.

- `approvals.request` (owner, manager, supervisor): ask, cancel your own, resubmit your own.
- `approvals.decide` (owner, manager, supervisor): read, decide, reassign, escalate, comment.
- `approvals.manage` (owner, manager): see every request; cancel or resubmit anyone's; step in for someone below you.
- **Deciding** needs `approvals.decide` + the kind's permission above, and the request to be assigned to you (named, or your role), or you hold `approvals.manage` and rank strictly above the assignee (owner above manager above supervisor). A peer cannot override a peer.
- **Nobody decides their own request**, owners included.
- A reviewer named on a request must be an active team member who could decide it, and not the requester. A supervisor cannot be named on an order change.

## 3. Actions

| Action | Route | Rule |
|---|---|---|
| Ask | `POST /v1/approval-requests` | One open request per kind and record (409 otherwise). `idempotencyKey` returns the first. |
| Approve / Reject / Request changes | `POST …/:id/approve`, `/reject`, `/request-changes` | Reject and request-changes need a reason (3+ characters). Only while `pending`; a second decision gets 409 with the earlier outcome. |
| Resubmit | `POST …/:id/resubmit` | After "changes requested": requester edits payload/evidence, new deadline, back to `pending`. |
| Reassign | `POST …/:id/reassign` | Exactly one of person or role; the new reviewer must be able to decide. |
| Escalate | `POST …/:id/escalate` | One step up the ladder supervisor → manager → owner; +24 h; at most 5 times; 409 at the top. |
| Cancel | `POST …/:id/cancel` | Requester or `approvals.manage`, while open. |
| Comment | `POST …/:id/comments` | Open requests only. |
| List | `GET /v1/approval-requests?scope=mine\|requested\|all&status=&kind=&entityType=&entityId=` | Keyset paging (`limit`, `cursor`). People without `approvals.manage` see only what concerns them. Each item has `can: {decide, reassign, escalate, cancel, resubmit}` for the buttons. |
| Kinds | `GET /v1/approval-requests/kinds` | Labels, record types, default reviewer, needed permission. |

## 4. Expiry and escalation

A request that is still `pending` after `expiresAt` either **expires** (default) or, with `onExpiry: "escalate"`, moves up one reviewer and gets 24 more hours (then expires at the top). There is no auto-approve. Expiry is enforced three ways, so a lapsed request is never decided: when anyone reads or changes it, when a list is read, and by a worker job (`APPROVAL_EXPIRY_MS`, default 30 s; 0 turns it off). Each request is settled once under its row lock, so several workers can run the job.

## 5. Simultaneous decisions

Every change locks the request row (`SELECT … FOR UPDATE`), re-checks the status inside the lock and updates with a status guard. Ten people approving at once give one 200 and nine 409s, one history entry and one event.

## 6. Events

Written to the outbox in the same transaction as the change; workflows can start from them (`GET /v1/triggers/events`). Payloads hold ids and codes only, no comments or names.

- `approval.requested`: `approvalId, kind, entityType, entityId, source, sourceRef?, assigneeRole?`
- `approval.decided`: `approvalId, kind, entityType, entityId, outcome (approved | rejected | changes_requested | expired | cancelled), source, sourceRef?`

## 7. Not built

- **A screen.** The center is API-only so far; the `can` flags on each item are there for one.
- **Notifying the reviewer** (email, WhatsApp, push). The events exist; sending would be a queue job on top of them.
- **Delegation and out-of-office schedules**; use reassign.
- **Acting on a decision automatically.** By design the center never changes the record; the requester does it through the owning service.
- **An existing approval for reports** (`ReportsService.approve`) and the workflow `approval.human` node are untouched and still work; the center is for decisions about a record that several people, or a rule, need to coordinate.

## 8. Agent results (Chunk 12)

An AI agent's finished result can be sent here for a person to see (`docs/AGENTS.md` §6). Such a request has `entityType: "agent_run"`, `entityId` = the run, `source: "agent"`, `sourceRef` = the run id, no requester, idempotency key `agent:<run id>`, and a payload with the agent id, run id and the result (or `resultTruncated` when it does not fit in 8,000 characters; open the run to read it). `agent_run` is accepted by `order_creation`, `order_change`, `evidence_verification`, `ai_buyer_message`, `generated_report` and `high_risk_action`. The reviewer is the kind's default role. Approving or rejecting records the decision on the run (`approval.status`) and nothing else: no order is created, no message is sent.
