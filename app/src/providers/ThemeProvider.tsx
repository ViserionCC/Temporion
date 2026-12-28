import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ThemeMode } from '@azb/shared';
import { applyAccent, applyTheme, cacheAppearance, readCachedAccent, readCachedTheme, resolveTheme } from '@/lib/theme';
import { isHexColor } from '@/lib/color';

interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: 'light' | 'dark';
  accent: string;
  /** Wendet ein Theme sofort an (und aktualisiert den Start-Cache) */
  setTheme: (mode: ThemeMode) => void;
  /** Wendet eine Akzentfarbe sofort an (und aktualisiert den Start-Cache) */
  setAccent: (hex: string) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children, initialTheme, initialAccent }: {
  children: ReactNode;
  initialTheme?: ThemeMode;
  initialAccent?: string;
}) {
  const [theme, setThemeState] = useState<ThemeMode>(() => initialTheme ?? readCachedTheme());
  const [accent, setAccentState] = useState<string>(() => initialAccent ?? readCachedAccent());
  const [resolvedTheme, setResolved] = useState<'light' | 'dark'>(() => resolveTheme(theme));

  useEffect(() => {
    setResolved(applyTheme(theme));
    if (theme !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolved(applyTheme('system'));
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [theme]);

  useEffect(() => {
    applyAccent(accent);
  }, [accent]);

  useEffect(() => {
    cacheAppearance(theme, accent);
  }, [theme, accent]);

  const setTheme = useCallback((mode: ThemeMode) => setThemeState(mode), []);
  const setAccent = useCallback((hex: string) => {
    if (isHexColor(hex)) setAccentState(hex.toLowerCase());
  }, []);

  const value = useMemo(
    () => ({ theme, resolvedTheme, accent, setTheme, setAccent }),
    [theme, resolvedTheme, accent, setTheme, setAccent],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme muss innerhalb von ThemeProvider verwendet werden.');
  return ctx;
}
