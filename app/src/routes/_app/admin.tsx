import { createFileRoute } from '@tanstack/react-router';
import { RequireAdmin } from '@/components/guards';
import AdminPage from '@/pages/admin/AdminPage';

export const Route = createFileRoute('/_app/admin')({
  component: () => (
    <RequireAdmin>
      <AdminPage />
    </RequireAdmin>
  ),
});
