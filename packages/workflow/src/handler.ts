import type { Json } from "./expr";

/**
 * The contract between the engine and the code that does a node's work. Definitions describe a node; a handler does it.
 * Handlers live in the worker (or any package that imports this one), never in the definition, so the engine and the
 * registry stay free of business code and a new node needs no change to either.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface NodeContext {
  orgId: string;
  executionId: string;
  nodeId: string;
  /** 1 on the first try. */
  attempt: number;
  /** Rehearsal run: a handler must not cause real outside effects when this is true. */
  shadow: boolean;
  /** Fixed for the whole execution, so a retry sees the same time. */
  now: Date;
  /** Aborted when the node's timeout passes. A handler that waits on something must watch it. */
  signal: AbortSignal;
  /** A key that is the same for every retry of this node in this execution. Pass it to providers that honour idempotency. */
  idempotencyKey: string;
  log(level: LogLevel, message: string, data?: Record<string, Json>): void;
}

/** What a handler returns. `port` picks which output handle fires; the default is "default". */
export interface NodeOutcome<O> { output: O; port?: string }

export type NodeHandler<C = Record<string, unknown>, I = Record<string, unknown>, O = Record<string, unknown>> =
  (ctx: NodeContext, input: I, config: C) => Promise<NodeOutcome<O>> | NodeOutcome<O>;

/** Throw these from a handler. The runtime reads the class to decide whether to retry. */
export class NodeError extends Error {
  constructor(message: string, readonly kind: "retryable" | "permanent" | "ambiguous") { super(message); this.name = "NodeError"; }
}
/** Try again later (network blip, provider busy). */
export class RetryableError extends NodeError { constructor(message: string) { super(message, "retryable"); } }
/** Will never work (bad input, deleted record). Do not retry. */
export class PermanentError extends NodeError { constructor(message: string) { super(message, "permanent"); } }
/** Something outside may or may not have happened (timeout after the request was sent). Hold for a person (D7). */
export class AmbiguousError extends NodeError { constructor(message: string) { super(message, "ambiguous"); } }
