// 主题模式：跟随系统 / 浅色 / 深色。只写 localStorage，不进设置文件。
export type ThemeMode = 'system' | 'light' | 'dark';

const KEY = 'artist-theme';
const MEDIA = '(prefers-color-scheme: dark)';

export function getTheme(): ThemeMode {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch { return 'system'; }
}

export function applyTheme(mode: ThemeMode): void {
  try { localStorage.setItem(KEY, mode); } catch { /* 隐私模式下忽略 */ }
  const prefersDark = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(MEDIA).matches;
  const dark = mode === 'dark' || (mode === 'system' && prefersDark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function watchSystemTheme(): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(MEDIA);
  const onChange = () => { if (getTheme() === 'system') applyTheme('system'); };
  query.addEventListener?.('change', onChange);
  return () => query.removeEventListener?.('change', onChange);
}
