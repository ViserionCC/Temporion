import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { createQueryClient } from '@/lib/queryClient';
import { DEFAULT_LOGO_URL, logoUrl, useBranding } from '@/hooks/useBranding';
import { AuthProvider } from '@/providers/AuthProvider';
import { ThemeProvider, useTheme } from '@/providers/ThemeProvider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { PublicOnly, RequireAdmin, RequireAuth } from '@/components/guards';
import { AppShell } from '@/components/layout/AppShell';
import { PageSkeleton } from '@/components/ui/skeleton';
import { LoginPage } from '@/pages/LoginPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { EntryPage } from '@/pages/EntryPage';

const DashboardPage = lazy(() => import('@/pages/DashboardPage'));
const CalendarPage = lazy(() => import('@/pages/CalendarPage'));
const MonthPage = lazy(() => import('@/pages/MonthPage'));
const ExportPage = lazy(() => import('@/pages/ExportPage'));
const SettingsPage = lazy(() => import('@/pages/settings/SettingsPage'));
const AdminPage = lazy(() => import('@/pages/admin/AdminPage'));

function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return <Toaster theme={resolvedTheme} position="bottom-right" closeButton richColors={false} toastOptions={{ duration: 4000 }} />;
}

/** Das hochgeladene Logo (Administration → Erscheinungsbild) ist auch das Favicon des Browser-Tabs. */
function FaviconSync() {
  const { data } = useBranding();
  const url = logoUrl(data);
  const name = data?.appName;
  useEffect(() => {
    if (name) document.title = name;
  }, [name]);
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    if (url === DEFAULT_LOGO_URL) link.type = 'image/svg+xml';
    else link.removeAttribute('type'); // PNG, JPEG oder WebP: der Browser erkennt das selbst
    link.href = url;
  }, [url]);
  return null;
}

export function AppRoutes() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Routes>
        <Route element={<PublicOnly />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Route>
        <Route element={<RequireAuth />}>
          <Route element={<AppShell />}>
            <Route index element={<DashboardPage />} />
            <Route path="erfassen/:date?" element={<EntryPage />} />
            <Route path="kalender" element={<CalendarPage />} />
            <Route path="monat" element={<MonthPage />} />
            <Route path="export" element={<ExportPage />} />
            <Route path="einstellungen" element={<SettingsPage />} />
            <Route element={<RequireAdmin />}>
              <Route path="admin" element={<AdminPage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}

export function App() {
  const [queryClient] = useState(createQueryClient);
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <FaviconSync />
        <ThemeProvider>
          <TooltipProvider delayDuration={300}>
            <BrowserRouter>
              <AuthProvider>
                <AppRoutes />
              </AuthProvider>
            </BrowserRouter>
            <ThemedToaster />
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
