import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { isLanguage, isRtl, translate, type Language, type StringKey } from '@/i18n';

const KEY = 'exora.lang';

interface I18n { lang: Language; rtl: boolean; setLang: (l: Language) => void; t: (key: StringKey, vars?: Record<string, string | number>) => string }
const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Language>('en');
  useEffect(() => { SecureStore.getItemAsync(KEY).then((v) => { if (isLanguage(v)) setLangState(v); }).catch(() => {}); }, []);
  const setLang = useCallback((l: Language) => { setLangState(l); SecureStore.setItemAsync(KEY, l).catch(() => {}); }, []);
  const value = useMemo<I18n>(() => ({ lang, rtl: isRtl(lang), setLang, t: (key, vars) => translate(lang, key, vars) }), [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error('useI18n outside I18nProvider');
  return v;
}
