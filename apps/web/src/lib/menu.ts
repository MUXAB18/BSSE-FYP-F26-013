/** What the person chose to do with the left menu: hide pages, reorder them, show counts, and where the logo leads. */
export interface MenuPrefs { hidden: string[]; order: string[]; badges: boolean; start: string }
export const DEFAULT_MENU: MenuPrefs = { hidden: [], order: [], badges: true, start: "/dashboard" };
/** Home cannot be hidden: it is where the logo and "start page" fall back to. */
export const ALWAYS_SHOWN = ["/dashboard"];

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
export const isMenu = (v: unknown): v is MenuPrefs => {
  const m = v as MenuPrefs | null;
  return !!m && strings(m.hidden) && strings(m.order) && typeof m.badges === "boolean" && typeof m.start === "string" && m.start.startsWith("/");
};

type Entry = readonly [href: string, ...rest: unknown[]];

/** One group of the menu in the order the person chose. Pages they never moved keep their own place after the ones they did. */
export function arrange<T extends Entry>(items: readonly T[], menu: MenuPrefs): T[] {
  const rank = (href: string, i: number) => { const r = menu.order.indexOf(href); return r === -1 ? menu.order.length + i : r; };
  return items.map((x, i) => ({ x, r: rank(x[0], i) })).sort((a, b) => a.r - b.r).map((e) => e.x);
}
/** The same group with the hidden pages taken out. */
export const visible = <T extends Entry>(items: readonly T[], menu: MenuPrefs): T[] =>
  arrange(items, menu).filter((x) => ALWAYS_SHOWN.includes(x[0]) || !menu.hidden.includes(x[0]));

/** Swaps one page with its neighbour inside its group. `groups` are the hrefs of every group in the order shown now. */
export function moveItem(groups: string[][], href: string, by: -1 | 1): string[] {
  const next = groups.map((g) => [...g]);
  for (const g of next) {
    const i = g.indexOf(href), j = i + by;
    if (i !== -1 && j >= 0 && j < g.length) [g[i], g[j]] = [g[j], g[i]];
  }
  return next.flat();
}

export const toggleHidden = (menu: MenuPrefs, href: string): MenuPrefs =>
  ALWAYS_SHOWN.includes(href) ? menu : { ...menu, hidden: menu.hidden.includes(href) ? menu.hidden.filter((h) => h !== href) : [...menu.hidden, href] };
