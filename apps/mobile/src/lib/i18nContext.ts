import { createContext, useContext } from 'react';
import { formatRelativeTime, normalizeLanguage, translate, type Language } from './i18nCore';

export { formatRelativeTime, normalizeLanguage, translate, type Language };

export type LanguageContextValue = {
  lang: Language;
  setLang: (next: Language) => Promise<void>;
  toggleLang: () => Promise<void>;
  tx: (idText: string, enText: string) => string;
};

export const LanguageContext = createContext<LanguageContextValue>({
  lang: 'id',
  setLang: async () => {},
  toggleLang: async () => {},
  tx: (idText: string) => idText,
});

export function useI18n(): LanguageContextValue {
  return useContext(LanguageContext);
}
