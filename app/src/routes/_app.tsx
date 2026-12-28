import { createFileRoute } from '@tanstack/react-router';
import { RequireAuth } from '@/components/guards';
import { AppShell } from '@/components/layout/AppShell';

export const Route = createFileRoute('/_app')({
  component: () => (
    <RequireAuth>
      <AppShell />
    </RequireAuth>
  ),
});
