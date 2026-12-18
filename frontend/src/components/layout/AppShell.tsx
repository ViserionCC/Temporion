import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { Dialog as D } from 'radix-ui';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { DEFAULT_SETTINGS } from '@azb/shared';
import { useBranding } from '@/hooks/useBranding';
import { useSettings } from '@/hooks/useSettings';
import { OnboardingDialog } from '@/components/OnboardingDialog';
import { useTheme } from '@/providers/ThemeProvider';
import { Brand, NavList, Sidebar } from './Sidebar';
import { ThemeToggle } from './ThemeToggle';
import { UserMenu } from './UserMenu';
import { NAV_ITEMS } from './nav';

/** Übernimmt Theme und Akzentfarbe aus den Benutzereinstellungen (Server = maßgeblich). */
function SettingsSync() {
  const { data } = useSettings();
  const { setTheme, setAccent } = useTheme();
  const { data: branding } = useBranding();
  useEffect(() => {
    if (data) setTheme(data.theme);
  }, [data, setTheme]);
  // Die Akzentfarbe legt allein der Administrator fest (Administration → Erscheinungsbild).
  useEffect(() => {
    if (branding) setAccent(branding.accentColor ?? DEFAULT_SETTINGS.accentColor);
  }, [branding, setAccent]);
  return null;
}

function MobileNav() {
  const [open, setOpen] = useState(false);
  return (
    <D.Root open={open} onOpenChange={setOpen}>
      <D.Trigger asChild>
        <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Menü öffnen">
          <Menu />
        </Button>
      </D.Trigger>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40 lg:hidden" />
        <D.Content
          className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-border bg-surface px-3 py-4 shadow-pop focus:outline-none lg:hidden"
          aria-describedby={undefined}
        >
          <div className="flex items-center justify-between">
            <Brand />
            <D.Close asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Menü schließen"><X /></Button>
            </D.Close>
          </div>
          <D.Title className="sr-only">Navigation</D.Title>
          <div className="mt-6 flex-1 overflow-y-auto">
            <NavList onNavigate={() => setOpen(false)} />
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function CurrentTitle() {
  const { pathname } = useLocation();
  const item = [...NAV_ITEMS].sort((a, b) => b.to.length - a.to.length)
    .find((i) => (i.end ? pathname === i.to : pathname.startsWith(i.to)));
  return <span className="truncate text-sm font-medium text-muted-foreground lg:hidden">{item?.label ?? ''}</span>;
}

export function AppShell() {
  const location = useLocation();
  return (
    <div className="flex min-h-screen bg-background">
      <SettingsSync />
      <OnboardingDialog />
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/85 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/70 sm:px-6">
          <MobileNav />
          <CurrentTitle />
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            <UserMenu />
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <ErrorBoundary key={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
