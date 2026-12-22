# Business rules engine (Chunk 11, ADR-034)

A rule is **data**: nested conditions over named facts, and a short list of actions from a fixed menu. There is no expression string, no script, no function call, no regular expression from user input, and no `eval` or `Function` anywhere. A rule cannot do anything but evaluate its conditions and ask the owning service to act.

Code: `packages/domain/src/rules/` (pure: facts, validator, evaluator, conflicts; no I/O), `packages/shared/src/rules.ts` (the JSON shape), `apps/api/src/rules.service.ts` (storing, activating, applying), `rule-facts.ts` (gathering facts from real records), `rules.controller.ts`. Tables: `business_rules`, `business_rule_versions` (immutable), `rule_firings`. Tests: `packages/domain/src/rules/rules.test.ts`, `apps/api/test/rules.test.ts`.

## 1. Shape of a rule

```json
{
  "when": { "all": [
    { "fact": "stage.status", "op": "ne", "value": "done" },
    { "fact": "order.shipped", "op": "eq", "value": false },
    { "fact": "order.daysToShip", "op": "lt", "value": 0 }
  ] },
  "then": [ { "type": "raise_event", "topic": "delivery.risk_detected", "severity": "high",
              "message": "{{order.code}}: {{stage.name}} is {{order.daysToShip}} days past the ship date" } ],
  "stopOnMatch": false,
  "dedupe": "once"
}
```

**Conditions**: `all` (AND), `any` (OR), `not`; a comparison `{fact, op, value}`; `{collection, quantifier: any|all|none, where}` over a list; `{count, op, value}` for the size of a list. Nesting up to 6 deep and 60 conditions.
**Operators** (checked against the fact's kind): `eq ne gt gte lt lte` (numbers, dates; `eq ne` for text, choices, yes/no), `in not_in` (up to 50 values), `contains starts_with ends_with` (text, case-sensitive), `is_empty not_empty` (also lists). A value is a literal, another fact `{"fact": "..."}`, or for dates a moment relative to now `{"now": {"days": -7}}`.
**Missing facts** satisfy only `is_empty`, `ne` and `not_in`. Every other comparison is false, so a rule never matches on something it could not read. `all` over an empty list is false.
**Text** in messages and labels may contain `{{fact.path}}` placeholders (a name only; nothing is computed). A missing value prints `n/a`.
**Priority** is a number, lower runs first (ties by name). `stopOnMatch` ends the run for that record after the rule matches. `dedupe` is `once` (a rule acts once per record) or `daily`.
**Time** is an input to the evaluator, so the same rule over the same facts at the same moment always gives the same answer.

## 2. Rule sets and their facts

`GET /v1/rule-sets` returns the exact fact tree (for an editor). A rule may only name facts listed there.

- `production_stage` (one stage of a lot): `now`; `stage` (code, name, status, quantities, startedAt, completedAt, daysSinceStart, hasVendor); `lot`; `order` (code, status, **shipped**, promisedShipDate, requestedShipDate, **daysToShip**, total, currency); `customer` (name, **invoiceMode**, reportMode).
- `order` (one order): `now`; `order` (the same, plus invoiceCount, invoicedMinor, uninvoicedMinor, paidMinor); `customer`; `stages` (list); `invoices` (list, with status and amounts from the invoice service); `evidence` (verifiedCount, pendingCount, changesRequestedCount, rejectedCount).

Facts are stored columns, counts and sums. **There is no "overdue" or "eligible" fact on purpose**: those are business definitions, and the rule author writes them from dates and amounts (`order.daysToShip < 0`, `evidence.verifiedCount >= 1 and order.uninvoicedMinor > 0`). Evidence is "verified" when an `evidence_verification` approval for one of the order's stages or progress entries was approved in the approval center. The buyer setting is `customers.invoice_mode` (`auto_draft` or `approve_first`, default `approve_first`; `PUT /v1/customers/:id/invoice-mode`, needs customers.manage).

## 3. Actions

| Action | Does | Goes through |
|---|---|---|
| `raise_event` | Writes the `delivery.risk_detected` event (ids, severity, message); workflows can start from it. | The outbox, in the firing's transaction. |
| `request_approval` | Asks a person to decide (any kind that fits the record). `entity: "self"` or `"order"`. | `ApprovalsService.create`: reviewer, record and kind checks apply. |
| `create_invoice_draft` | Creates a draft milestone invoice: a fixed amount, or a percent of a number fact. | `InvoicesService.create`: numbering, the order-value cap and audit apply. A refusal is recorded as a failed firing, never worked around. |

A rule acts **with the permissions of the person who switched it on** (`activatedBy`): `orders.write` for invoices, `approvals.request` for approvals. If that person leaves the team or loses the permission the action fails with a plain reason and nothing is created; switching the rule on again re-checks it.

## 4. Authoring: versions, validation, activation, conflicts

- `POST /v1/rules` creates a rule (off) with version 1; `POST /v1/rules/:id/versions` adds a version; versions are never changed (a trigger refuses). The active version changes only by `POST /v1/rules/:id/activate {versionNo?}` (also the way back to an older one) and `…/deactivate`.
- **Every definition is validated** on save, in `POST /v1/rules/validate` (no saving), and **again at activation**: strict shape (unknown keys are errors), every fact exists, every operator suits its fact, every value has the right type or is one of the allowed choices, every placeholder resolves, every approval kind suits its record, an amount comes from a number fact. Errors name the path (`when.all[1].value`).
- **Conflicts.** Activation is refused (409, with the names) when another active rule in the set gives the same outcome for records both could match and nothing orders them: same priority, or the earlier one does not stop the run. Two rules are treated as exclusive only when a plain contradiction proves it (for example `invoiceMode eq auto_draft` against `eq approve_first`, or non-overlapping number ranges). Activations in one set are serialised so two cannot slip past each other.
- `POST /v1/rules/:id/test {entityId, versionNo?}` evaluates any stored version against a real record and returns the facts, the reasoning and what it would do. It changes nothing.

## 5. Running

The worker sweeps every company with an active rule (`RULES_SWEEP_MS`, default 60 s; 0 turns it off): for each rule set it looks at up to 500 open stages or orders and applies the rules. `POST /v1/rules/apply {ruleSet, entityId}` (rules.manage) does one record now. Each action first **claims** a `rule_firings` row (unique per rule, record, day-or-once and action), so concurrent sweeps act once; the service key (`rule:<id>:<record>:<n>`) makes the invoice and approval calls idempotent as well. A failed action is retried by later sweeps, at most 3 attempts, then left failed and visible in `GET /v1/rules/:id/firings`.

## 6. Example rules (from the brief)

1. *Production stage overdue and order not shipped → delivery-risk event:* the JSON above.
2. *Evidence verified and the milestone is open → draft the invoice, or ask, by the buyer's setting:* two rules in the `order` set, exclusive on `customer.invoiceMode`:
   `when all[ evidence.verifiedCount >= 1, order.uninvoicedMinor > 0, customer.invoiceMode eq auto_draft ]` then `create_invoice_draft {label: "Milestone {{order.code}}", amount: {fromFact: "order.uninvoicedMinor", percent: 30}}`;
   the same `when` with `approve_first` then `request_approval {kind: invoice_generation, entity: "self", assigneeRole: manager}`.

## 7. Not built

- **Event-driven evaluation.** Rules are evaluated by the sweep and on request, not the instant an event arrives (up to a minute later).
- **Delivery-risk and evidence are only what the data allows.** There is no server-side "delayed stage" rule, planned stage dates, shipment record or evidence record, so rules express them from dates and approvals (see §2).
- **A rule editor screen**, rule export/import, and per-rule dry-run over many records at once.
- **More actions** (notify a buyer, change an order). Each would need the owning service to exist first.
