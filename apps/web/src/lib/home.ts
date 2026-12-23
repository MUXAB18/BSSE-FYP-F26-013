/** The cards on the Home screen a person can hide or move. The first group is the wide column, the second the side column. */
export const CARDS = {
  main: { todos: "Needs you today", running: "In production", closer: "Look closer" },
  side: { leads: "Leads to follow up", inbox: "Inbox", agenda: "Calendar week" },
} as const;
export type Column = keyof typeof CARDS;
export interface Layout { order: string[]; hidden: string[]; }
export const EVERY = Object.values(CARDS).flatMap((c) => Object.keys(c));
export const DEFAULT_LAYOUT: Layout = { order: EVERY, hidden: ["agenda"] };
export const isLayout = (v: unknown): v is Layout => {
  const l = v as Layout | null;
  return !!l && Array.isArray(l.order) && Array.isArray(l.hidden) && EVERY.every((k) => l.order.includes(k));
};
export const inColumn = (l: Layout, c: Column) => l.order.filter((k) => k in CARDS[c]);
/** Swaps a card with its neighbour inside one column. */
export function moveCard(layout: Layout, c: Column, k: string, by: -1 | 1): Layout {
  const col = inColumn(layout, c);
  const i = col.indexOf(k), j = i + by;
  if (i === -1 || j < 0 || j >= col.length) return layout;
  [col[i], col[j]] = [col[j], col[i]];
  return { ...layout, order: (Object.keys(CARDS) as Column[]).flatMap((x) => (x === c ? col : inColumn(layout, x))) };
}
