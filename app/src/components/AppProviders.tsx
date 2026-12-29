import { useEffect, useState, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { createQueryClient } from '@/lib/queryClient';
import { DEFAULT_LOGO_URL, logoUrl, useBranding } from '@/hooks/useBranding';
import { AuthProvider } from '@/providers/AuthProvider';
import { ThemeProvider, useTheme } from '@/providers/ThemeProvider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ErrorBoundary } from '@/components/ErrorBoundary';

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

/** Alle Provider der Anwendung; wird im Root-Route-Component innerhalb des Routers gerendert. */
export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <FaviconSync />
        <ThemeProvider>
          <TooltipProvider delayDuration={300}>
            <AuthProvider>{children}</AuthProvider>
            <ThemedToaster />
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
