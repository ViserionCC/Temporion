import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export function StatTile({ label, value, sub, icon: Icon, tone = 'default', className, children }: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  icon?: LucideIcon;
  tone?: 'default' | 'accent' | 'success' | 'danger' | 'warning';
  className?: string;
  children?: ReactNode;
}) {
  const toneCls = {
    default: 'text-foreground',
    accent: 'text-accent-text',
    success: 'text-success',
    danger: 'text-danger',
    warning: 'text-warning',
  }[tone];
  return (
    <div className={cn('rounded-xl border border-border bg-surface p-4 shadow-card', className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
        {Icon && <Icon className="size-4 text-subtle-foreground" aria-hidden />}
      </div>
      <p className={cn('mt-2 text-2xl font-semibold tracking-tight tabular-nums', toneCls)}>{value}</p>
      {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
      {children}
    </div>
  );
}
