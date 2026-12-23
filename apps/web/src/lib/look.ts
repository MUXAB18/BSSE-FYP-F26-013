/**
 * Every look choice that is kept on <html data-*> so CSS can use it before React runs.
 * The value "" (nothing set) is always the default. Anything not listed here is ignored when it is read back.
 */
export const LOOK = {
  theme: ["dark"],
  accent: ["lime", "sky", "coral", "lilac", "custom"],
  density: ["compact", "roomy"],
  radius: ["sharp", "soft"],
  bg: ["plain"],
  glass: ["solid"],
  motion: ["reduce"],
  contrast: ["high"],
  text: ["large", "larger"],
} as const satisfies Record<string, readonly string[]>;
export type LookKey = keyof typeof LOOK;
export const LOOK_KEYS = Object.keys(LOOK) as LookKey[];

export const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

/** Text colour that stays readable on a chosen accent: dark on light colours, white on dark ones. */
export function onColour(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 150 ? "#1f2227" : "#ffffff";
}

/** Runs in <head> before first paint, so the saved look never flashes. Keep the colour rule the same as onColour above. */
export const LOOK_SCRIPT = `try{var o=${JSON.stringify(LOOK)},d=document.documentElement,s=localStorage;for(var k in o){var v=s.getItem("exora-"+k);if(o[k].indexOf(v)>-1)d.dataset[k]=v}if(s.getItem("exora-theme")==="auto"){d.dataset.themeMode="auto";if(matchMedia("(prefers-color-scheme: dark)").matches)d.dataset.theme="dark"}if(d.dataset.accent==="custom"){var c=s.getItem("exora-accent-custom");if(/^#[0-9a-f]{6}$/i.test(c||"")){var n=parseInt(c.slice(1),16),l=.299*(n>>16)+.587*((n>>8)&255)+.114*(n&255);d.style.setProperty("--custom-accent",c);d.style.setProperty("--custom-on",l>150?"#1f2227":"#ffffff")}else delete d.dataset.accent}}catch(e){}`;
