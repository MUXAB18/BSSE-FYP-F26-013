/**
 * Design tokens, copied from the web app (apps/web/src/app/globals.css): pale blue canvas, white surfaces,
 * near-black primary with a yellow accent, and the same status colours. Font: Urbanist (Latin) and Noto Naskh Arabic (Urdu).
 */
export interface Palette {
  bg: string; surface: string; surfaceSolid: string; sunken: string; border: string; field: string;
  text: string; muted: string;
  primary: string; onPrimary: string; primarySoft: string;
  accent: string; accentSoft: string; onAccent: string;
  ok: string; okInk: string; okSoft: string;
  warn: string; warnInk: string; warnSoft: string;
  danger: string; dangerInk: string; dangerSoft: string;
  info: string; infoInk: string; infoSoft: string;
  lime: string; coral: string; peach: string; sky: string;
  washA: string; washB: string; washC: string;
}

export const Colors: Record<'light' | 'dark', Palette> = {
  light: {
    bg: '#edf2fb', surface: 'rgba(255,255,255,0.78)', surfaceSolid: '#ffffff', sunken: 'rgba(28,38,78,0.055)', border: 'rgba(28,38,78,0.09)', field: '#8a93a8',
    text: '#0e1118', muted: '#5d6578',
    primary: '#0e1016', onPrimary: '#ffffff', primarySoft: 'rgba(28,38,78,0.08)',
    accent: '#ffd45c', accentSoft: '#fff0c4', onAccent: '#1a1c22',
    ok: '#1f8a4c', okInk: '#17683a', okSoft: '#d9f4e3',
    warn: '#b76e00', warnInk: '#7d4b00', warnSoft: '#ffeebd',
    danger: '#d2463b', dangerInk: '#a12a21', dangerSoft: '#fddedc',
    info: '#2563eb', infoInk: '#1d4fb8', infoSoft: '#dbe6ff',
    lime: '#c6ecb0', coral: '#ff9d95', peach: '#ffd3a3', sky: '#b7d4ff',
    washA: '#ffe7cc', washB: '#ffe2ee', washC: '#dfe8ff',
  },
  dark: {
    bg: '#0c0f16', surface: 'rgba(255,255,255,0.065)', surfaceSolid: '#1a1e29', sunken: 'rgba(255,255,255,0.07)', border: 'rgba(255,255,255,0.1)', field: '#7d8497',
    text: '#eef0f6', muted: '#a9b0c1',
    primary: '#f2f4f9', onPrimary: '#0e1016', primarySoft: 'rgba(255,255,255,0.1)',
    accent: '#ffd45c', accentSoft: '#40350f', onAccent: '#1a1c22',
    ok: '#4acb7f', okInk: '#8bdf9f', okSoft: 'rgba(74,203,127,0.16)',
    warn: '#f0a63a', warnInk: '#f5c368', warnSoft: 'rgba(240,166,58,0.16)',
    danger: '#ff7a6e', dangerInk: '#ffa59d', dangerSoft: 'rgba(255,122,110,0.16)',
    info: '#6ea0ff', infoInk: '#a3c2ff', infoSoft: 'rgba(110,160,255,0.16)',
    lime: '#9fd37f', coral: '#f5857c', peach: '#e8b681', sky: '#8fbfea',
    washA: '#3a2a1e', washB: '#3a2231', washC: '#202a45',
  },
};

export const Spacing = { one: 4, two: 8, three: 12, four: 16, five: 24, six: 32, seven: 48 } as const;
export const Radius = { field: 14, card: 24, pill: 999 } as const;
/** Worker app tap targets (docs/DESIGN.md §5.4). */
export const Tap = { min: 56, primary: 64 } as const;

export const FontFamily = {
  en: { 400: 'Urbanist_400Regular', 500: 'Urbanist_500Medium', 600: 'Urbanist_600SemiBold', 700: 'Urbanist_700Bold', 800: 'Urbanist_800ExtraBold' },
  ur: { 400: 'NotoNaskhArabic_400Regular', 500: 'NotoNaskhArabic_500Medium', 600: 'NotoNaskhArabic_600SemiBold', 700: 'NotoNaskhArabic_700Bold', 800: 'NotoNaskhArabic_700Bold' },
} as const;
export type Weight = keyof typeof FontFamily.en;
