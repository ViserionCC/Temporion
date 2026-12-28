import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';

const styles = {
  info: { cls: 'border-info/25 bg-info-soft text-info', Icon: Info },
  success: { cls: 'border-success/25 bg-success-soft text-success', Icon: CheckCircle2 },
  warning: { cls: 'border-warning/25 bg-warning-soft text-warning', Icon: TriangleAlert },
  danger: { cls: 'border-danger/25 bg-danger-soft text-danger', Icon: AlertCircle },
} as const;

export function Alert({ variant = 'info', title, children, className }: {
  variant?: keyof typeof styles;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const { cls, Icon } = styles[variant];
  return (
    <div role={variant === 'danger' ? 'alert' : 'status'} className={cn('flex gap-2.5 rounded-lg border px-3.5 py-3 text-[13px]', cls, className)}>
      <Icon className="mt-px size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className="text-foreground/80">{children}</div>}
      </div>
    </div>
  );
}
