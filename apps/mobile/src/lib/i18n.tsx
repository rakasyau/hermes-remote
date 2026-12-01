import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';
import {
  LanguageContext,
  formatRelativeTime,
  normalizeLanguage,
  translate,
  useI18n,
  type Language,
  type LanguageContextValue,
} from './i18nContext';

export {
  LanguageContext,
  formatRelativeTime,
  normalizeLanguage,
  translate,
  useI18n,
  type Language,
  type LanguageContextValue,
};

const LANG_KEY = 'hermes-remote.lang.v1';

async function loadSavedLanguage(): Promise<Language> {
  try {
    if (Platform.OS === 'web') {
      return normalizeLanguage(globalThis.localStorage?.getItem(LANG_KEY));
    }
    return normalizeLanguage(await SecureStore.getItemAsync(LANG_KEY));
  } catch {
    return 'id';
  }
}

async function saveLanguage(lang: Language): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      globalThis.localStorage?.setItem(LANG_KEY, lang);
      return;
    }
    await SecureStore.setItemAsync(LANG_KEY, lang);
  } catch {
    // Ignore storage persistence errors on locked/restricted environments.
  }
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Language>('id');

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      loadSavedLanguage()
        .then((saved) => {
          if (alive) setLangState(saved);
        })
        .catch(() => {});
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const setLang = useCallback(async (next: Language) => {
    const normalized = normalizeLanguage(next);
    setLangState(normalized);
    await saveLanguage(normalized);
  }, []);

  const toggleLang = useCallback(async () => {
    const next: Language = lang === 'id' ? 'en' : 'id';
    await setLang(next);
  }, [lang, setLang]);

  const tx = useCallback((idText: string, enText: string) => translate(lang, idText, enText), [lang]);

  const value = useMemo<LanguageContextValue>(() => ({
    lang,
    setLang,
    toggleLang,
    tx,
  }), [lang, setLang, toggleLang, tx]);

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function LanguageSwitch() {
  const { lang, setLang } = useI18n();
  return (
    <View style={styles.switchWrap} accessibilityRole="radiogroup" accessibilityLabel="Bahasa antarmuka / UI language">
      {(['id', 'en'] as const).map((code) => {
        const active = lang === code;
        return (
          <Pressable
            key={code}
            onPress={() => { setLang(code).catch(() => {}); }}
            accessibilityRole="radio"
            accessibilityState={{ checked: active }}
            accessibilityLabel={code === 'id' ? 'Bahasa Indonesia' : 'English'}
            hitSlop={4}
            style={[styles.segment, active && styles.segmentActive]}
          >
            <Text style={[styles.segmentText, active && styles.segmentTextActive]}>
              {code.toUpperCase()}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  switchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 999,
    padding: 2,
    gap: 2,
  },
  segment: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    minWidth: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentActive: {
    backgroundColor: theme.accent,
  },
  segmentText: {
    color: theme.muted,
    fontSize: 11,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: theme.bg,
    fontWeight: '700',
  },
});
