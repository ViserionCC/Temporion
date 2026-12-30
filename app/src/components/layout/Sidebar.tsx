import { NavLink } from '@/lib/router';
import { Clock3 } from 'lucide-react';
import { useAuth } from '@/providers/AuthProvider';
import { cn } from '@/lib/utils';
import { DEFAULT_APP_NAME } from '@azb/shared';
import { logoUrl, useBranding } from '@/hooks/useBranding';
import { NAV_ITEMS } from './nav';

export function Brand() {
  const { data } = useBranding();
  const url = logoUrl(data);
  return (
    <div className="flex items-center gap-2.5 px-2">
      {url ? (
        <img src={url} alt="Logo" className="h-9 max-w-[5.5rem] shrink-0 object-contain" />
      ) : (
        <div className="flex size-7 items-center justify-center rounded-lg bg-accent text-accent-fg shadow-xs">
          <Clock3 className="size-4" aria-hidden />
        </div>
      )}
      <div className="min-w-0 leading-tight">
        <p className="truncate text-sm font-semibold tracking-tight">{data?.appName ?? DEFAULT_APP_NAME}</p>
        <p className="truncate text-[11px] text-muted-foreground">Arbeitszeiterfassung</p>
      </div>
    </div>
  );
}

export function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const { user } = useAuth();
  const items = NAV_ITEMS.filter((i) => !i.adminOnly || (!!user && user.role !== 'user'));
  return (
    <nav aria-label="Hauptnavigation" className="space-y-0.5">
      {items.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              'group flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors ' +
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              isActive
                ? 'bg-accent-soft text-accent-text'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )
          }
        >
          {({ isActive }) => (
            <>
              <Icon className={cn('size-4 shrink-0', isActive ? 'text-accent-text' : 'text-subtle-foreground group-hover:text-foreground')} aria-hidden />
              {label}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

export function Sidebar() {
  return (
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-surface px-3 py-4 lg:flex">
      <Brand />
      <div className="mt-6 flex-1 overflow-y-auto">
        <NavList />
      </div>
      <p className="px-2 text-[11px] text-subtle-foreground">Daten verschlüsselt gespeichert</p>
    </aside>
  );
}
