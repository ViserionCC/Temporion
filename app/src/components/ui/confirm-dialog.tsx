import { useEffect, useState, type ReactNode } from 'react';
import { AlertDialog as A } from 'radix-ui';
import { Button } from './button';
import { Input } from './input';
import { Label } from './label';

/**
 * Bestätigungsdialog. Mit `confirmText` muss der Benutzer zur Bestätigung einen Text
 * (z. B. Benutzernamen) eintippen – für besonders folgenreiche Aktionen.
 */
export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel = 'Bestätigen', cancelLabel = 'Abbrechen', destructive, loading, onConfirm, confirmText, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  confirmText?: string;
  children?: ReactNode;
}) {
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (!open) setTyped('');
  }, [open]);
  const blocked = confirmText !== undefined && typed.trim() !== confirmText;

  return (
    <A.Root open={open} onOpenChange={onOpenChange}>
      <A.Portal>
        <A.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <A.Content className="fixed left-1/2 top-1/2 z-50 grid w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl border border-border bg-surface-raised p-6 shadow-pop focus:outline-none">
          <div className="space-y-2">
            <A.Title className="text-base font-semibold tracking-tight">{title}</A.Title>
            {description ? (
              <A.Description className="text-sm text-muted-foreground">{description}</A.Description>
            ) : (
              <A.Description className="sr-only">Bitte bestätigen</A.Description>
            )}
          </div>
          {children}
          {confirmText !== undefined && (
            <div className="space-y-1.5">
              <Label htmlFor="confirm-text">
                Zur Bestätigung <span className="font-mono font-semibold">{confirmText}</span> eingeben
              </Label>
              <Input id="confirm-text" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </div>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <A.Cancel asChild>
              <Button variant="secondary" disabled={loading}>{cancelLabel}</Button>
            </A.Cancel>
            <Button
              variant={destructive ? 'danger' : 'primary'}
              loading={loading}
              disabled={blocked}
              onClick={() => void onConfirm()}
            >
              {confirmLabel}
            </Button>
          </div>
        </A.Content>
      </A.Portal>
    </A.Root>
  );
}
