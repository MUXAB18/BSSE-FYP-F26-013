import { z } from "zod";
import { NodeError, PermanentError, RetryableError } from "../handler";
import type { DefinitionRegistry, ImplementationRegistry, NodeDefinition } from "../registry";
import { connectorOperations, operationType } from "./operations";
import { PortError, type BusinessPorts, type ConnectorOperation } from "./types";

/** True when an upstream node's output says a person approved (the Human approval node's `decision`). */
const approvedUpstream = (outputs: Readonly<Record<string, unknown>>) =>
  Object.values(outputs).some((o) => !!o && typeof o === "object" && (o as { decision?: unknown }).decision === "approved");

/** Turns what a service says into the engine's error classes, so retry and "route to the error path" behave. */
export function translate(e: unknown): never {
  if (e instanceof NodeError) throw e;
  if (e instanceof PortError) {
    if (e.kind === "unavailable") throw new RetryableError(e.message);
    throw new PermanentError(e.message);
  }
  throw new RetryableError(e instanceof Error ? `The business service failed: ${e.message}` : "The business service failed");
}

/**
 * Registers one node type per connector operation: `sialtrace.<operation>`. `ports` is null in a process that only
 * validates and lists nodes (the API); such a node is listed and validated but cannot run there. The worker passes real
 * ports built from the existing services, so a workflow that validates in the API runs the same operation in the worker.
 */
export function registerConnectors(defs: DefinitionRegistry, impls: ImplementationRegistry, ports: BusinessPorts | null): void {
  for (const { connector, op } of connectorOperations()) {
    const type = operationType(op.id);
    const def: NodeDefinition<Record<string, unknown>> = {
      type, version: 1, compatibleFrom: 1, name: op.name, category: op.effect === "write" ? "action" : "processing", description: op.description,
      input: op.input, output: op.output, config: op.config as z.ZodType<Record<string, unknown>>, inputs: ["in"], outputs: ["default"],
      sideEffect: op.effect, permission: op.permission, timeoutMs: op.limits.timeoutMs, retry: op.limits.retry,
      requiresApproval: op.approval === "required", onAmbiguous: "retry", execution: "handler",
      connector: { id: connector, operation: op.id, effect: op.effect, approval: op.approval, idempotency: op.idempotency.kind === "none" ? op.idempotency.why : `Engine key passed to ${op.idempotency.service}`, maxItems: op.limits.maxItems, backedBy: op.backedBy },
    };
    defs.register(def);
    impls.register({ type, version: 1, execute: (ctx, rawInput, config) => execute(op, ports, ctx, rawInput, config as Record<string, unknown>) });
  }
}

async function execute(op: ConnectorOperation, ports: BusinessPorts | null, ctx: Parameters<ConnectorOperation["run"]>[0]["ctx"], rawInput: unknown, config: Record<string, unknown>) {
  if (!ports) throw new PermanentError("The business services are not connected to this process");
  if (!ctx.permissions.has(op.permission)) throw new PermanentError(`The person this workflow runs as may not use "${op.name}" (needs ${op.permission})`);
  const checked = (op.inputCheck as z.ZodType).safeParse(rawInput ?? {});
  if (!checked.success) throw new PermanentError(`${op.name}: ${checked.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
  const input = checked.data as Row;
  if (op.effect === "write") {
    if (ctx.shadow && op.rehearse) { ctx.log("info", `${op.name}: rehearsal, nothing changed`); return { output: op.rehearse(input as never) }; }
    if (!ctx.permissions.userId) throw new PermanentError(`${op.name} changes business data, so the workflow must run as a person (start it manually or give the trigger a run-as member)`);
    if (op.approval === "required" && !approvedUpstream(ctx.outputs)) throw new PermanentError(`${op.name} needs an approved Human approval before it, and none approved`);
  }
  try {
    const output = await op.run({ ctx, orgId: ctx.orgId, input: input as never, config: config as never, ports });
    ctx.log("info", `${op.name}: done`);
    return { output };
  } catch (e) { return translate(e); }
}
type Row = Record<string, unknown>;
