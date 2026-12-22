import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { createDefaultRegistry } from "./builtins";
import { registerDataNodes } from "./nodes/data";
import { httpOptionsFromEnv, registerHttpNodes, type HttpNodeOptions } from "./nodes/http";
import { registerQualityNodes } from "./nodes/rejection-rate";
import { registerConnectors } from "./connectors/register";
import type { BusinessPorts } from "./connectors/types";
import { ImplementationRegistry, type DefinitionRegistry } from "./registry";

/**
 * The node types of this installation: the built-ins, the quality node, and any module listed in FLOW_NODE_MODULES.
 * The API and the worker must build the same registry, or a workflow could validate in one and not run in the other.
 */
export async function loadRegistries(files: readonly string[] = [], log: (m: string, d?: Record<string, unknown>) => void = () => undefined, ports: BusinessPorts | null = null, http: HttpNodeOptions = httpOptionsFromEnv()): Promise<{ defs: DefinitionRegistry; impls: ImplementationRegistry }> {
  const defs = createDefaultRegistry(), impls = new ImplementationRegistry();
  registerQualityNodes(defs, impls);
  registerDataNodes(defs, impls);
  registerConnectors(defs, impls, ports);
  registerHttpNodes(defs, impls, http);
  for (const file of files.map((s) => s.trim()).filter(Boolean)) {
    const mod = (await import(pathToFileURL(resolve(file)).href)) as { default?: (d: DefinitionRegistry, i: ImplementationRegistry) => void };
    if (typeof mod.default !== "function") throw new Error(`${file} must export default (defs, impls) => void`);
    mod.default(defs, impls);
    log("node module loaded", { file });
  }
  return { defs, impls };
}
export const nodeModulesFromEnv = (env: Record<string, string | undefined> = process.env) => (env.FLOW_NODE_MODULES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
