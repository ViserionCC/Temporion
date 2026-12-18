import type { ReactNode } from 'react';
import { Clock3 } from 'lucide-react';
import { useEffect } from 'react';
import { ThemeToggle } from '@/components/layout/ThemeToggle';
import { logoUrl, useBranding } from '@/hooks/useBranding';
import { useTheme } from '@/providers/ThemeProvider';

export function AuthLayout({ title, description, children, footer }: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { data: branding } = useBranding();
  const { setAccent } = useTheme();
  const url = logoUrl(branding);
  useEffect(() => {
    if (branding?.accentColor) setAccent(branding.accentColor);
  }, [branding?.accentColor, setAccent]);
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <div className="flex justify-end p-4"><ThemeToggle /></div>
      <div className="flex flex-1 items-start justify-center px-4 pb-16 pt-4 sm:items-center sm:pt-0">
        <div className="w-full max-w-sm">
          <div className="mb-6 flex flex-col items-center text-center">
            {url ? (
              <img src={url} alt="Logo" className="mb-4 max-h-16 max-w-48 object-contain" />
            ) : (
              <div className="mb-4 flex size-10 items-center justify-center rounded-xl bg-accent text-accent-fg shadow-card">
                <Clock3 className="size-5" aria-hidden />
              </div>
            )}
            {branding?.appName && <p className="mb-1 text-sm font-medium text-muted-foreground">{branding.appName}</p>}
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
            {description && <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>}
          </div>
          <div className="rounded-xl border border-border bg-surface p-6 shadow-card">{children}</div>
          {footer && <div className="mt-4 text-center text-sm text-muted-foreground">{footer}</div>}
        </div>
      </div>
    </div>
  );
}
