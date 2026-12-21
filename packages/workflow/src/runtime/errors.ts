/** Errors the engine's callers see. Each has a stable `code` so an API layer can map it without parsing messages. */
export type EngineErrorCode = "not_found" | "not_runnable" | "bad_trigger" | "bad_payload" | "unsupported" | "forbidden" | "conflict" | "bad_state";
export class EngineError extends Error {
  constructor(message: string, readonly code: EngineErrorCode, readonly problems: string[] = []) { super(message); this.name = "EngineError"; }
}
/** Thrown inside a transaction when this worker no longer holds the job's lease. The transaction rolls back and the result is dropped. */
export class StaleLeaseError extends Error { constructor() { super("The lease on this job was lost"); this.name = "StaleLeaseError"; } }
/** Test seam: throw it from a hook to model a process that dies at that point (nothing after it runs). */
export class SimulatedCrash extends Error { constructor(readonly phase: string) { super(`Simulated crash after ${phase}`); this.name = "SimulatedCrash"; } }
