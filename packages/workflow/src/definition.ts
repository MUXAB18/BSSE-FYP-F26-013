import { z } from "zod";

/** Hard limits (decision D9). Loops are allowed only through an explicit loop node (see registry/builtins). */
export const LIMITS = { nodes: 100, edges: 400, parallel: 10, triggers: 4, loopIterations: 50, loops: 3 } as const;

/** Lower snake case, so a node id can be used as a name inside expressions: `nodes.verify_claims.output.passed`. */
export const nodeIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, digits and underscores, starting with a letter");
export const handleSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

/**
 * One box in a workflow. Its input and output schemas are not stored here: they come from the node type's definition
 * (and, for a few nodes, from `config`), so a stored workflow can never disagree with the registry about its own shape.
 */
export const nodeSchema = z.object({
  id: nodeIdSchema,
  type: z.string().min(1).max(80),
  /** Display name shown on the canvas. */
  name: z.string().trim().min(1).max(120),
  /** Which version of the node type this node was built against. */
  version: z.number().int().min(1).default(1),
  /** A disabled node is skipped at run time: nothing runs, and what depends on it is skipped too. */
  enabled: z.boolean().default(true),
  config: z.record(z.string(), z.unknown()).default({}),
  /** Where each input field of the node gets its value: an expression over `trigger` and `nodes.<id>.output`. */
  inputs: z.record(z.string(), z.string().max(500)).default({}),
  /** Canvas position. Has no effect on execution and is left out of the plan hash. */
  position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
}).strict();

export const edgeSchema = z.object({
  from: nodeIdSchema,
  /** Output handle of the source node. "default" is the normal one. */
  fromHandle: handleSchema.default("default"),
  to: nodeIdSchema,
  /** Input handle of the target node. */
  toHandle: handleSchema.default("in"),
  /** Optional expression over `trigger` and `nodes.<id>.output`. The connection only fires when it is true. */
  condition: z.string().max(500).optional(),
}).strict();

export const graphSchema = z.object({
  nodes: z.array(nodeSchema).min(1).max(LIMITS.nodes),
  edges: z.array(edgeSchema).max(LIMITS.edges),
}).strict();

export type NodeDef = z.infer<typeof nodeSchema>;
export type EdgeDef = z.infer<typeof edgeSchema>;
export type GraphDef = z.infer<typeof graphSchema>;
export type GraphInput = z.input<typeof graphSchema>;

export const edgeId = (e: Pick<EdgeDef, "from" | "fromHandle" | "to" | "toHandle">) => `${e.from}.${e.fromHandle}>${e.to}.${e.toHandle}`;
