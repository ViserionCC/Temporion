import { Database, HardDriveDownload, KeyRound, ServerCog } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { useFeatures, useSaveOrgFeatures } from '@/hooks/useFeatures';
import { useDbTest, useSystemInfo, useSystemSettings, useUpdateSystemSettings } from '@/hooks/useAdmin';
import { errorMessage } from '@/lib/api';
import { formatDuration } from '@/lib/utils';

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{value}</dd>
    </div>
  );
}

export function SystemTab() {
  const sys = useSystemSettings();
  const upd = useUpdateSystemSettings();
  const info = useSystemInfo();
  const db = useDbTest();
  const feats = useFeatures();
  const saveFeats = useSaveOrgFeatures();

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Card>
        <CardHeader title="Optionale Funktionen" description="Standard für die gesamte Organisation. Benutzer können abweichend unter Einstellungen → Erweitert selbst einschalten." />
        <CardContent className="space-y-4">
          {([
            ['compTime', 'Zeitausgleich', 'Abwesenheitsart „Zeitausgleich“ in der Erfassung'],
            ['overtime', 'Überstunden', 'Überstundenkonto, Über-/Minusstunden und Differenzen'],
          ] as const).map(([key, label, hint]) => (
            <div key={key} className="flex items-center gap-3">
              <Switch
                id={`feat-${key}`}
                checked={feats.org[key]}
                disabled={saveFeats.isPending}
                onCheckedChange={(c) => saveFeats.mutate({ ...feats.org, [key]: c }, {
                  onSuccess: () => toast.success(`${label}: ${c ? 'für die Organisation an' : 'für die Organisation aus'}`),
                  onError: (e) => toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) }),
                })}
              />
              <Label htmlFor={`feat-${key}`} className="flex flex-col gap-0.5">
                <span>{label} {feats.org[key] ? 'ist aktiv' : 'ist standardmäßig aus'}</span>
                <span className="text-xs font-normal text-muted-foreground">{hint}</span>
              </Label>
            </div>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader title="Registrierung" description="Legt fest, ob sich neue Benutzer selbst registrieren dürfen." />
        <CardContent>
          {sys.error ? <Alert variant="danger">{errorMessage(sys.error)}</Alert> : !sys.data ? <Skeleton className="h-8 w-64" /> : (
            <div className="flex items-center gap-3">
              <Switch
                id="reg-enabled"
                checked={sys.data.registrationEnabled}
                disabled={upd.isPending}
                onCheckedChange={(c) => upd.mutate({ registrationEnabled: c }, {
                  onSuccess: () => toast.success(c ? 'Registrierung aktiviert' : 'Registrierung deaktiviert'),
                  onError: (e) => toast.error('Änderung fehlgeschlagen', { description: errorMessage(e) }),
                })}
              />
              <Label htmlFor="reg-enabled">Selbstregistrierung erlauben</Label>
              <Badge variant={sys.data.registrationEnabled ? 'warning' : 'neutral'}>{sys.data.registrationEnabled ? 'offen' : 'geschlossen'}</Badge>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader
          title="Datenbank"
          description="Prüft die Verbindung zur MySQL/MariaDB-Datenbank."
          actions={
            <Button variant="secondary" size="sm" loading={db.isPending} onClick={() => db.mutate(undefined, {
              onError: (e) => toast.error('Verbindungstest fehlgeschlagen', { description: errorMessage(e) }),
            })}>
              <Database /> Datenbankverbindung testen
            </Button>
          }
        />
        <CardContent>
          {db.data ? (
            <Alert variant={db.data.ok ? 'success' : 'danger'} title={db.data.ok ? 'Verbindung erfolgreich' : 'Verbindung fehlgeschlagen'}>
              Server-Version {db.data.version} · Antwortzeit {db.data.latencyMs} ms
            </Alert>
          ) : db.error ? (
            <Alert variant="danger" title="Verbindung fehlgeschlagen">{errorMessage(db.error)}</Alert>
          ) : (
            <p className="text-[13px] text-muted-foreground">Noch kein Test durchgeführt.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader title="Systeminformationen" actions={<ServerCog className="size-4 text-subtle-foreground" />} />
        <CardContent className="pt-2">
          {info.error ? <Alert variant="danger">{errorMessage(info.error)}</Alert> : !info.data ? <Skeleton className="h-48" /> : (
            <dl className="divide-y divide-border">
              <InfoRow label="App-Version" value={info.data.appVersion} />
              <InfoRow label="Node.js" value={info.data.nodeVersion} />
              <InfoRow label="Datenbank" value={info.data.dbVersion} />
              <InfoRow label="Python (Excel-Modul)" value={info.data.pythonAvailable ? <Badge variant="success">verfügbar</Badge> : <Badge variant="danger">nicht verfügbar</Badge>} />
              <InfoRow label="Laufzeit" value={formatDuration(info.data.uptimeSeconds)} />
              <InfoRow label="Benutzer" value={info.data.userCount} />
            </dl>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader title="Verschlüsselung" actions={<KeyRound className="size-4 text-subtle-foreground" />} />
        <CardContent className="pt-2">
          {!info.data ? <Skeleton className="h-40" /> : (
            <>
              <dl className="divide-y divide-border">
                <InfoRow label="Algorithmus" value={info.data.encryption.algorithm} />
                <InfoRow label="Aktiver Master-Key" value={<span className="font-mono">{info.data.encryption.activeMasterKeyId}</span>} />
                <InfoRow label="Frühere Master-Keys" value={info.data.encryption.previousMasterKeyIds.length ? info.data.encryption.previousMasterKeyIds.join(', ') : '–'} />
                <InfoRow label="Benutzerschlüssel (DEK)" value={info.data.encryption.userKeys} />
                <InfoRow
                  label="Auf altem Master-Key"
                  value={info.data.encryption.keysOnOldMaster > 0
                    ? <Badge variant="warning">{info.data.encryption.keysOnOldMaster}</Badge>
                    : <Badge variant="success">0</Badge>}
                />
              </dl>
              {info.data.encryption.keysOnOldMaster > 0 && (
                <Alert variant="warning" className="mt-3">
                  Einige Schlüssel sind noch mit einem früheren Master-Key gesichert. Führen Sie die Rotation aus:
                  <code className="ml-1 rounded bg-muted px-1 font-mono text-xs">npm run rotate-master-key -w backend</code>
                </Alert>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card className="xl:col-span-2">
        <CardHeader title="Backup & Wiederherstellung" actions={<HardDriveDownload className="size-4 text-subtle-foreground" />} />
        <CardContent className="space-y-3 text-sm leading-relaxed text-foreground/90">
          <p>
            Alle persönlichen Arbeitszeitdaten liegen verschlüsselt (AES-256-GCM, Schlüssel pro Benutzer) in der Datenbank.
            Ein vollständiges Backup besteht daher aus <strong>zwei getrennt aufzubewahrenden Teilen</strong>:
          </p>
          <ol className="list-decimal space-y-1 pl-5">
            <li><strong>Datenbank-Dump</strong> der Anwendungstabellen (z. B. regelmäßig per <code className="rounded bg-muted px-1 font-mono text-xs">mysqldump --single-transaction</code>).</li>
            <li><strong>Master-Key</strong> (<code className="rounded bg-muted px-1 font-mono text-xs">MASTER_KEY</code>, <code className="rounded bg-muted px-1 font-mono text-xs">MASTER_KEY_ID</code> und ggf. <code className="rounded bg-muted px-1 font-mono text-xs">MASTER_KEYS_PREVIOUS</code>) aus der Umgebung – sicher und getrennt vom Dump, z. B. im Passwortmanager oder Tresor.</li>
          </ol>
          <p>
            Ohne Master-Key ist ein Datenbank-Backup nicht lesbar; ohne Datenbank-Backup nützt der Schlüssel nichts.
            Zur Wiederherstellung den Dump einspielen, dieselben Schlüssel in der Umgebung setzen und die Anwendung starten.
            Wiederherstellungen regelmäßig testen. Details siehe <strong>README.md</strong> im Projektverzeichnis (Abschnitt Backup).
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
