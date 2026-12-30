import { useState } from 'react';
import { Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { ROLE_LABELS, type AdminUser, type Role } from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Tooltip } from '@/components/ui/tooltip';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { useAdminUsers, useDeleteAdminUser, useOrganizations, useUpdateAdminUser, type AdminUserPatch } from '@/hooks/useAdmin';
import { useAuth } from '@/providers/AuthProvider';
import { errorMessage } from '@/lib/api';
import { formatDateTimeDE } from '@/lib/utils';

const NO_ORG = '-';
const ROLE_EFFECT: Record<Role, string> = {
  admin: 'erhält vollen Zugriff auf die Administration (nicht auf fremde Arbeitszeitdaten).',
  org_admin: 'verwaltet künftig die Excel-Vorlagen des eigenen Unternehmens, sonst nichts.',
  user: 'wird zu einem normalen Benutzer.',
};
const SOURCE = { local: 'Lokal', ldap: 'LDAP', ad: 'AD' } as const;

export function UsersTab() {
  const { user: me } = useAuth();
  const { data, isPending, error } = useAdminUsers();
  const { data: organizations } = useOrganizations();
  const update = useUpdateAdminUser();
  const del = useDeleteAdminUser();
  const [toDelete, setToDelete] = useState<AdminUser | null>(null);
  const [roleChange, setRoleChange] = useState<{ user: AdminUser; role: Role } | null>(null);

  const patch = (u: AdminUser, p: AdminUserPatch, msg: string) =>
    update.mutate({ id: u.id, patch: p }, {
      onSuccess: () => toast.success(msg),
      onError: (e) => toast.error('Änderung fehlgeschlagen', { description: errorMessage(e) }),
    });

  if (error) return <Alert variant="danger" title="Benutzer konnten nicht geladen werden">{errorMessage(error)}</Alert>;

  return (
    <Card className="overflow-hidden">
      {isPending ? (
        <div className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
      ) : !data?.length ? (
        <EmptyState icon={Users} title="Keine Benutzer vorhanden" />
      ) : (
        <Table>
          <THead>
            <TR className="border-0">
              <TH>Benutzer</TH>
              <TH>Quelle</TH>
              <TH>Unternehmen</TH>
              <TH>Rolle</TH>
              <TH>Aktiv</TH>
              <TH>Angelegt</TH>
              <TH>Letzte Anmeldung</TH>
              <TH className="text-right">Aktionen</TH>
            </TR>
          </THead>
          <TBody>
            {data.map((u) => {
              const self = u.id === me?.id;
              return (
                <TR key={u.id} className={!u.active ? 'text-muted-foreground' : undefined}>
                  <TD>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground">{u.username}</span>
                      {self && <Badge variant="accent">Sie</Badge>}
                    </div>
                    <div className="text-xs text-muted-foreground">{u.email || '–'}</div>
                  </TD>
                  <TD><Badge variant="outline">{SOURCE[u.authSource]}</Badge></TD>
                  <TD>
                    <Select
                      aria-label={`Unternehmen von ${u.username}`}
                      className="h-8 w-40"
                      value={u.organizationId === null ? NO_ORG : String(u.organizationId)}
                      disabled={!organizations || update.isPending}
                      onValueChange={(v) => patch(u, { organizationId: v === NO_ORG ? null : Number(v) }, `Unternehmen von ${u.username} geändert`)}
                      options={[{ value: NO_ORG, label: '– keines –' }, ...(organizations ?? []).map((o) => ({ value: String(o.id), label: o.name }))]}
                    />
                  </TD>
                  <TD>
                    <Select
                      aria-label={`Rolle von ${u.username}`}
                      className="h-8 w-44"
                      value={u.role}
                      disabled={self || update.isPending}
                      onValueChange={(r) => setRoleChange({ user: u, role: r as Role })}
                      options={(['user', 'org_admin', 'admin'] as const).map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
                    />
                  </TD>
                  <TD>
                    <Switch
                      aria-label={`${u.username} ${u.active ? 'deaktivieren' : 'aktivieren'}`}
                      checked={u.active}
                      disabled={self || update.isPending}
                      onCheckedChange={(c) => patch(u, { active: c }, c ? `${u.username} aktiviert` : `${u.username} deaktiviert – alle Sitzungen beendet`)}
                    />
                  </TD>
                  <TD className="whitespace-nowrap tabular-nums">{formatDateTimeDE(u.createdAt)}</TD>
                  <TD className="whitespace-nowrap tabular-nums">{formatDateTimeDE(u.lastLoginAt)}</TD>
                  <TD className="text-right">
                    {self ? (
                      <Tooltip content="Das eigene Konto kann nicht gelöscht werden">
                        <span><Button variant="danger-ghost" size="icon-sm" disabled aria-label="Löschen nicht möglich"><Trash2 /></Button></span>
                      </Tooltip>
                    ) : (
                      <Button variant="danger-ghost" size="icon-sm" aria-label={`${u.username} löschen`} onClick={() => setToDelete(u)}>
                        <Trash2 />
                      </Button>
                    )}
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}

      <ConfirmDialog
        open={!!roleChange}
        onOpenChange={(o) => !o && setRoleChange(null)}
        title={roleChange ? `Rolle „${ROLE_LABELS[roleChange.role]}“ vergeben?` : ''}
        description={roleChange ? `${roleChange.user.username} ${ROLE_EFFECT[roleChange.role]}` : undefined}
        confirmLabel="Rolle ändern"
        loading={update.isPending}
        onConfirm={() => {
          if (!roleChange) return;
          const { user, role } = roleChange;
          update.mutate({ id: user.id, patch: { role } }, {
            onSuccess: () => {
              toast.success(`Rolle von ${user.username} geändert`);
              setRoleChange(null);
            },
            onError: (e) => {
              toast.error('Rolle konnte nicht geändert werden', { description: errorMessage(e) });
              setRoleChange(null);
            },
          });
        }}
      />

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(o) => !o && setToDelete(null)}
        title={`Benutzer „${toDelete?.username ?? ''}“ endgültig löschen?`}
        description="Das Konto, alle Arbeitszeitdaten, Einstellungen und Schlüssel dieses Benutzers werden unwiderruflich gelöscht. Dies kann nicht rückgängig gemacht werden."
        confirmLabel="Endgültig löschen"
        destructive
        confirmText={toDelete?.username}
        loading={del.isPending}
        onConfirm={() => {
          if (!toDelete) return;
          const u = toDelete;
          del.mutate(u.id, {
            onSuccess: () => {
              toast.success(`${u.username} wurde gelöscht`);
              setToDelete(null);
            },
            onError: (e) => toast.error('Löschen fehlgeschlagen', { description: errorMessage(e) }),
          });
        }}
      />
    </Card>
  );
}
