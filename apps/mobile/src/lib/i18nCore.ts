export type Language = 'id' | 'en';

export function normalizeLanguage(raw: unknown): Language {
  return raw === 'en' ? 'en' : 'id';
}

export function translate(lang: Language, idText: string, enText: string): string {
  return lang === 'en' ? enText : idText;
}

export function formatRelativeTime(tsSeconds: number, lang: Language = 'id'): string {
  if (!tsSeconds) return '';
  const diff = Math.max(0, Date.now() / 1000 - tsSeconds);
  if (diff < 60) return lang === 'en' ? 'just now' : 'baru saja';
  if (diff < 3600) {
    const mins = Math.max(1, Math.round(diff / 60));
    return lang === 'en' ? `${mins}m ago` : `${mins} mnt lalu`;
  }
  if (diff < 86400) {
    const hours = Math.round(diff / 3600);
    return lang === 'en' ? `${hours}h ago` : `${hours} jam lalu`;
  }
  if (diff < 86400 * 7) {
    const days = Math.round(diff / 86400);
    return lang === 'en' ? `${days}d ago` : `${days} hari lalu`;
  }
  return new Date(tsSeconds * 1000).toLocaleDateString(lang === 'en' ? 'en-US' : 'id-ID', {
    day: 'numeric',
    month: 'short',
  });
}
