import type { ThemeMode } from '@azb/shared';
import { DEFAULT_SETTINGS } from '@azb/shared';
import { accentForeground, isHexColor } from './color';

export const THEME_CACHE_KEY = 'azb.theme';
export const ACCENT_CACHE_KEY = 'azb.accent';

/** Setzt --accent und --accent-fg am <html>. Abgeleitete Töne entstehen per color-mix() im CSS. */
export function applyAccent(hex: string, root: HTMLElement = document.documentElement): void {
  const color = isHexColor(hex) ? hex.toLowerCase() : DEFAULT_SETTINGS.accentColor;
  root.style.setProperty('--accent', color);
  root.style.setProperty('--accent-fg', accentForeground(color));
}

export function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return mode;
}

/** Schaltet die Klasse .dark am <html> und color-scheme. */
export function applyTheme(mode: ThemeMode, root: HTMLElement = document.documentElement): 'light' | 'dark' {
  const resolved = resolveTheme(mode);
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
  return resolved;
}

export function readCachedTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_CACHE_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    /* ignorieren */
  }
  return DEFAULT_SETTINGS.theme;
}

export function readCachedAccent(): string {
  try {
    const v = localStorage.getItem(ACCENT_CACHE_KEY);
    if (isHexColor(v)) return v;
  } catch {
    /* ignorieren */
  }
  return DEFAULT_SETTINGS.accentColor;
}

/** Start-Cache (nur Darstellung, keine Arbeitszeitdaten) */
export function cacheAppearance(theme: ThemeMode, accent: string): void {
  try {
    localStorage.setItem(THEME_CACHE_KEY, theme);
    localStorage.setItem(ACCENT_CACHE_KEY, accent);
  } catch {
    /* ignorieren */
  }
}
