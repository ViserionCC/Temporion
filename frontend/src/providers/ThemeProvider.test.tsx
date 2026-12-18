import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, useTheme } from './ThemeProvider';
import { applyAccent } from '@/lib/theme';
import { accentForeground } from '@/lib/color';

function Controls() {
  const { setAccent, setTheme, accent, resolvedTheme } = useTheme();
  return (
    <div>
      <span data-testid="accent">{accent}</span>
      <span data-testid="resolved">{resolvedTheme}</span>
      <button type="button" onClick={() => setAccent('#16A34A')}>grün</button>
      <button type="button" onClick={() => setAccent('kein-hex')}>ungültig</button>
      <button type="button" onClick={() => setTheme('dark')}>dunkel</button>
      <button type="button" onClick={() => setTheme('light')}>hell</button>
    </div>
  );
}

const root = () => document.documentElement;

describe('Akzentfarbe & Theme', () => {
  beforeEach(() => {
    localStorage.clear();
    root().removeAttribute('style');
    root().classList.remove('dark');
  });
  afterEach(() => localStorage.clear());

  it('applyAccent setzt --accent und eine kontrastreiche --accent-fg', () => {
    applyAccent('#4f46e5');
    expect(root().style.getPropertyValue('--accent')).toBe('#4f46e5');
    expect(root().style.getPropertyValue('--accent-fg')).toBe('#ffffff');
    applyAccent('#fde047'); // helles Gelb → dunkle Schrift
    expect(root().style.getPropertyValue('--accent-fg')).toBe('#09090b');
    expect(accentForeground('#475569')).toBe('#ffffff');
  });

  it('ThemeProvider wendet die Akzentfarbe sofort an und cacht sie', async () => {
    const user = userEvent.setup();
    render(<ThemeProvider initialAccent="#2563eb" initialTheme="light"><Controls /></ThemeProvider>);
    expect(root().style.getPropertyValue('--accent')).toBe('#2563eb');

    await user.click(screen.getByText('grün'));
    expect(root().style.getPropertyValue('--accent')).toBe('#16a34a');
    expect(screen.getByTestId('accent')).toHaveTextContent('#16a34a');
    expect(localStorage.getItem('azb.accent')).toBe('#16a34a');

    await user.click(screen.getByText('ungültig'));
    expect(root().style.getPropertyValue('--accent')).toBe('#16a34a');
  });

  it('schaltet die Klasse .dark am <html>', async () => {
    const user = userEvent.setup();
    render(<ThemeProvider initialTheme="light"><Controls /></ThemeProvider>);
    expect(root().classList.contains('dark')).toBe(false);
    await user.click(screen.getByText('dunkel'));
    expect(root().classList.contains('dark')).toBe(true);
    expect(screen.getByTestId('resolved')).toHaveTextContent('dark');
    expect(localStorage.getItem('azb.theme')).toBe('dark');
    await act(async () => {
      await user.click(screen.getByText('hell'));
    });
    expect(root().classList.contains('dark')).toBe(false);
  });

  it('liest Theme und Akzent aus dem Start-Cache', () => {
    localStorage.setItem('azb.accent', '#e11d48');
    localStorage.setItem('azb.theme', 'dark');
    render(<ThemeProvider><Controls /></ThemeProvider>);
    expect(root().style.getPropertyValue('--accent')).toBe('#e11d48');
    expect(root().classList.contains('dark')).toBe(true);
  });
});
