import { z } from "zod";
import type { DefinitionRegistry, ImplementationRegistry, NodeCategory, NodeDefinition, RetryPolicy, SideEffect } from "./registry";
import { describe, type Schema } from "./schema";

/** One node type as an editor needs it: plain JSON, nothing that runs. */
export interface CatalogEntry {
  type: string; version: number; name: string; description: string; category: NodeCategory;
  /** Input and output handles the node has. */
  inputs: readonly string[]; outputs: readonly string[];
  /** JSON Schema of `config` (draft 2020-12), taken from the same zod schema that validates it. */
  configSchema: Record<string, unknown>;
  /** Defaults the config schema fills in, so a new node starts valid where it can. */
  configDefaults: Record<string, unknown> | null;
  /** The fields a node reads (set through input bindings). */
  inputSchema: Schema;
  /** What it produces. For a node whose output depends on config this is the output with default config, or `any`. */
  outputSchema: Schema; outputDependsOnConfig: boolean;
  exprFields: readonly string[];
  sideEffect: SideEffect; permission: string | null; timeoutMs: number; retry: RetryPolicy;
  /** True when the engine runs it, or a handler is registered at the right version. Only these can be published. */
  runnable: boolean;
  /** Present on nodes that read or change business data through an existing service. */
  connector: NodeDefinition["connector"] | null;
  requiresApproval: boolean;
  summary: { input: string; output: string };
}

function jsonSchema(def: NodeDefinition): Record<string, unknown> {
  try { return z.toJSONSchema(def.config as unknown as z.ZodType, { io: "input", unrepresentable: "any" }) as Record<string, unknown>; }
  catch { return { type: "object" }; }
}

export function nodeCatalog(defs: DefinitionRegistry, impls: ImplementationRegistry): CatalogEntry[] {
  return defs.list().map((d) => {
    const parsed = d.config.safeParse({});
    const outputDependsOnConfig = typeof d.output === "function";
    const outputSchema: Schema = outputDependsOnConfig ? defs.outputOf(d.type, parsed.success ? (parsed.data as Record<string, unknown>) : {}) : (d.output as Schema);
    const impl = impls.get(d.type);
    return {
      type: d.type, version: d.version, name: d.name, description: d.description, category: d.category,
      inputs: d.inputs, outputs: d.outputs, configSchema: jsonSchema(d),
      configDefaults: parsed.success ? (parsed.data as Record<string, unknown>) : null,
      inputSchema: d.input, outputSchema, outputDependsOnConfig, exprFields: d.exprFields ?? [],
      sideEffect: d.sideEffect, permission: d.permission ?? null, timeoutMs: d.timeoutMs, retry: d.retry,
      runnable: d.execution === "engine" || (!!impl && impl.version === d.version),
      connector: d.connector ?? null, requiresApproval: !!d.requiresApproval,
      summary: { input: describe(d.input), output: describe(outputSchema) },
    };
  });
}
