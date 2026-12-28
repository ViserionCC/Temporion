import { ServerCrash } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from './ui/button';
import { errorMessage } from '@/lib/api';
import { useAuth } from '@/providers/AuthProvider';

export function ServerUnavailable() {
  const qc = useQueryClient();
  const { statusError } = useAuth();
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-sm text-center">
        <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-xl bg-danger-soft text-danger">
          <ServerCrash className="size-5" />
        </div>
        <h1 className="text-base font-semibold">Server nicht erreichbar</h1>
        <p className="mt-1 text-sm text-muted-foreground">{errorMessage(statusError, 'Die Verbindung zum Server ist fehlgeschlagen.')}</p>
        <Button className="mt-5" onClick={() => void qc.resetQueries({ queryKey: ['auth'] })}>Erneut versuchen</Button>
      </div>
    </div>
  );
}
