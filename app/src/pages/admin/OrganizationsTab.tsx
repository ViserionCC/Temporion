import { useState, type FormEvent } from 'react';
import { Building2, Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import type { Organization } from '@azb/shared';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useCreateOrganization, useDeleteOrganization, useOrganizations, useRenameOrganization } from '@/hooks/useAdmin';
import { errorMessage } from '@/lib/api';

export function OrganizationsTab() {
  const { data, isPending, error } = useOrganizations();
  const create = useCreateOrganization();
  const rename = useRenameOrganization();
  const del = useDeleteOrganization();
  const [name, setName] = useState('');
  const [edit, setEdit] = useState<{ id: number; name: string } | null>(null);
  const [toDelete, setToDelete] = useState<Organization | null>(null);

  const onCreate = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    create.mutate(name.trim(), {
      onSuccess: (o) => { setName(''); toast.success(`${o.name} angelegt`); },
      onError: (err) => toast.error('Anlegen fehlgeschlagen', { description: errorMessage(err) }),
    });
  };
  const onRename = (e: FormEvent) => {
    e.preventDefault();
    if (!edit?.name.trim()) return;
    rename.mutate({ id: edit.id, name: edit.name.trim() }, {
      onSuccess: () => { setEdit(null); toast.success('Name geändert'); },
      onError: (err) => toast.error('Umbenennen fehlgeschlagen', { description: errorMessage(err) }),
    });
  };

  if (error) return <Alert variant="danger" title="Unternehmen konnten nicht geladen werden">{errorMessage(error)}</Alert>;

  return (
    <Card className="max-w-4xl">
      <CardHeader
        title="Unternehmen"
        description="Ordnen Sie Benutzer unter „Benutzer“ einem Unternehmen zu und ernennen Sie dort Organisationsadmins. Diese verwalten nur die Excel-Vorlagen ihres eigenen Unternehmens."
      />
      <CardContent className="space-y-3">
        {isPending && <Skeleton className="h-12" />}
        {data?.length === 0 && <EmptyState icon={Building2} title="Noch keine Unternehmen" />}
        {data?.map((o) => (
          <div key={o.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2.5">
            {edit?.id === o.id ? (
              <form onSubmit={onRename} className="flex flex-1 items-center gap-2">
                <Input aria-label="Neuer Name" autoFocus maxLength={80} value={edit.name} onChange={(e) => setEdit({ id: o.id, name: e.target.value })} />
                <Button type="submit" size="icon-sm" variant="secondary" aria-label="Name speichern" loading={rename.isPending}><Check /></Button>
                <Button size="icon-sm" variant="ghost" aria-label="Abbrechen" onClick={() => setEdit(null)}><X /></Button>
              </form>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{o.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {o.userCount} Benutzer · {o.templateCount} {o.templateCount === 1 ? 'Vorlage' : 'Vorlagen'}
                  </p>
                </div>
                <Button size="icon-sm" variant="ghost" aria-label={`${o.name} umbenennen`} onClick={() => setEdit({ id: o.id, name: o.name })}><Pencil /></Button>
                <Button size="icon-sm" variant="danger-ghost" aria-label={`${o.name} löschen`} onClick={() => setToDelete(o)}><Trash2 /></Button>
              </>
            )}
          </div>
        ))}
      </CardContent>
      <CardFooter>
        <form onSubmit={onCreate} className="flex w-full flex-wrap gap-2">
          <Input className="max-w-xs" aria-label="Name des Unternehmens" placeholder="Name des Unternehmens" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" loading={create.isPending} disabled={!name.trim()}><Plus /> Anlegen</Button>
        </form>
      </CardFooter>
      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title="Unternehmen löschen?"
        description={toDelete ? `„${toDelete.name}“ und seine Vorlagen (${toDelete.templateCount}) werden unwiderruflich gelöscht. Zugeordnete Benutzer müssen vorher umgeordnet werden.` : ''}
        confirmLabel="Löschen"
        destructive
        loading={del.isPending}
        onConfirm={() => {
          if (!toDelete) return;
          del.mutate(toDelete.id, {
            onSuccess: () => toast.success('Unternehmen gelöscht'),
            onError: (err) => toast.error('Löschen fehlgeschlagen', { description: errorMessage(err) }),
            onSettled: () => setToDelete(null),
          });
        }}
      />
    </Card>
  );
}
