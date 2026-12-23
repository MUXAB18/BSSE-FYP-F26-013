import type { RecordLink } from "@exora/shared";

/** Where a record can be opened. Some record types have no page of their own; those show their id and name. */
export function recordHref(r: RecordLink): string | null {
  switch (r.type) {
    case "execution": return `/automation/executions/${r.id}`;
    case "order": return `/orders/${r.id}`;
    default: return null;
  }
}
