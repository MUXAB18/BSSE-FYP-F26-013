import { en, type StringKey } from './en';
import { ur } from './ur';

export type Language = 'en' | 'ur';
export const LANGUAGES: readonly Language[] = ['en', 'ur'];
export type { StringKey };

const tables: Record<Language, Record<StringKey, string>> = { en, ur };

/** Looks a string up and fills `{name}` placeholders. A missing key falls back to English, then to the key itself. */
export function translate(lang: Language, key: StringKey, vars?: Record<string, string | number>): string {
  const raw = tables[lang][key] ?? en[key] ?? key;
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

export const isRtl = (lang: Language) => lang === 'ur';
export const isLanguage = (v: unknown): v is Language => v === 'en' || v === 'ur';
