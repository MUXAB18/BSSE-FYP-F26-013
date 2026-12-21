import { z } from "zod";

/** Hard limits (decision D9): graphs are acyclic, at most 100 nodes and 10 branches leaving one node on one port. */
export const LIMITS = { nodes: 100, edges: 400, parallel: 10 } as const;

/** Lower snake case, so a node id can be used as a name inside expressions: `nodes.verify_claims.output.passed`. */
export const nodeIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, digits and underscores, starting with a letter");

export const nodeSchema = z.object({
  id: nodeIdSchema,
  type: z.string().min(1).max(80),
  name: z.string().max(120).optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  /** Canvas position for the visual editor. Has no effect on execution and is left out of the plan hash. */
  ui: z.object({ x: z.number(), y: z.number() }).optional(),
}).strict();

export const edgeSchema = z.object({
  from: nodeIdSchema,
  to: nodeIdSchema,
  /** Which output of `from` this edge leaves by. "default" is the normal one. */
  port: z.string().min(1).max(40).default("default"),
  /** Optional expression over `trigger` and `nodes.<id>.output`. The edge only fires when it is true. */
  condition: z.string().max(500).optional(),
}).strict();

export const graphSchema = z.object({
  nodes: z.array(nodeSchema).min(1).max(LIMITS.nodes),
  edges: z.array(edgeSchema).max(LIMITS.edges),
}).strict();

export type NodeDef = z.infer<typeof nodeSchema>;
export type EdgeDef = z.infer<typeof edgeSchema>;
export type GraphDef = z.infer<typeof graphSchema>;

export const edgeId = (e: Pick<EdgeDef, "from" | "port" | "to">) => `${e.from}:${e.port}>${e.to}`;
