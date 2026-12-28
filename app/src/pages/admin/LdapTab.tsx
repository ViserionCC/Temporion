import { useMemo, useState } from 'react';
import { CheckCircle2, PlugZap, Save, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import type { LdapConfig, LdapConfigInput, LdapConfigView, LdapKind, LdapSecurity } from '@azb/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Input, Textarea } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { useLdapSettings, useSaveLdap, useTestLdap } from '@/hooks/useAdmin';
import { ApiError, errorMessage } from '@/lib/api';
import { formatDateTimeDE } from '@/lib/utils';

export const LDAP_DEFAULTS: Record<LdapKind, LdapConfig> = {
  ldap: {
    enabled: false, host: '', port: 636, security: 'ldaps', rejectUnauthorized: true, caCert: '', baseDn: '', bindDn: '',
    userFilter: '(&(objectClass=person)(uid={{username}}))', usernameAttribute: 'uid', emailAttribute: 'mail',
    groupFilter: '', timeoutMs: 5000,
  },
  ad: {
    enabled: false, host: '', port: 636, security: 'ldaps', rejectUnauthorized: true, caCert: '', baseDn: '', bindDn: '',
    userFilter: '(&(objectClass=user)(sAMAccountName={{username}}))', usernameAttribute: 'sAMAccountName', emailAttribute: 'mail',
    groupFilter: '', timeoutMs: 5000,
  },
};

const TITLE: Record<LdapKind, string> = { ldap: 'LDAP', ad: 'Active Directory' };

/** Ausgangswerte: gespeicherte Konfiguration; leere Felder einer nie gespeicherten Konfiguration mit Voreinstellungen füllen */
function initialConfig(kind: LdapKind, view: LdapConfigView | undefined): LdapConfig {
  const d = LDAP_DEFAULTS[kind];
  if (!view) return { ...d };
  const { hasBindPassword: _h, updatedAt, ...cfg } = view;
  if (updatedAt) return { ...d, ...cfg };
  const merged = { ...d } as LdapConfig;
  for (const [k, v] of Object.entries(cfg) as Array<[keyof LdapConfig, LdapConfig[keyof LdapConfig]]>) {
    if (v !== '' && v !== null && v !== undefined && !(typeof v === 'number' && v === 0)) (merged as unknown as Record<string, unknown>)[k] = v;
  }
  return merged;
}

function validate(c: LdapConfig): Partial<Record<keyof LdapConfig, string>> {
  const e: Partial<Record<keyof LdapConfig, string>> = {};
  if (c.enabled || c.host) {
    if (!c.host.trim()) e.host = 'Server angeben.';
    else if (/^ldaps?:\/\//i.test(c.host.trim())) e.host = 'Nur den Hostnamen angeben (ohne ldap:// bzw. ldaps://).';
    if (!c.baseDn.trim()) e.baseDn = 'Base DN angeben.';
    if (!c.userFilter.includes('{{username}}')) e.userFilter = 'Der Filter muss den Platzhalter {{username}} enthalten.';
    else if (!/^\(.*\)$/.test(c.userFilter.trim())) e.userFilter = 'Der Filter muss in Klammern stehen.';
    if (!c.usernameAttribute.trim()) e.usernameAttribute = 'Attribut angeben.';
  }
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) e.port = 'Port zwischen 1 und 65535.';
  if (!Number.isInteger(c.timeoutMs) || c.timeoutMs < 1000 || c.timeoutMs > 60000) e.timeoutMs = 'Timeout zwischen 1000 und 60000 ms.';
  if (c.caCert.trim() && !c.caCert.includes('-----BEGIN CERTIFICATE-----')) e.caCert = 'Zertifikat im PEM-Format einfügen.';
  return e;
}

export function LdapTab({ kind }: { kind: LdapKind }) {
  const { data, isPending, error } = useLdapSettings();
  if (error) return <Alert variant="danger" title="Konfiguration konnte nicht geladen werden">{errorMessage(error)}</Alert>;
  if (isPending || !data) return <Skeleton className="h-[32rem] max-w-4xl" />;
  return <LdapForm key={`${kind}:${data[kind]?.updatedAt ?? 'neu'}`} kind={kind} view={data[kind]} />;
}

export function LdapForm({ kind, view }: { kind: LdapKind; view: LdapConfigView | undefined }) {
  const initial = useMemo(() => initialConfig(kind, view), [kind, view]);
  const [cfg, setCfg] = useState<LdapConfig>(initial);
  const [bindPassword, setBindPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [testUser, setTestUser] = useState('');
  const [testPassword, setTestPassword] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const save = useSaveLdap(kind);
  const test = useTestLdap(kind);


  const set = <K extends keyof LdapConfig>(k: K, v: LdapConfig[K]) => setCfg((c) => ({ ...c, [k]: v }));
  const errors = validate(cfg);
  const hasErrors = Object.keys(errors).length > 0;
  const err = (k: keyof LdapConfig) => (showErrors ? errors[k] : undefined);

  const buildInput = (): LdapConfigInput => {
    const input: LdapConfigInput = {
      ...cfg,
      host: cfg.host.trim(),
      baseDn: cfg.baseDn.trim(),
      bindDn: cfg.bindDn.trim(),
      userFilter: cfg.userFilter.trim(),
      usernameAttribute: cfg.usernameAttribute.trim(),
      emailAttribute: cfg.emailAttribute.trim(),
      groupFilter: cfg.groupFilter.trim(),
      caCert: cfg.caCert.trim(),
    };
    if (clearPassword) input.bindPassword = '';
    else if (bindPassword) input.bindPassword = bindPassword;
    return input;
  };

  const onSave = () => {
    setShowErrors(true);
    if (hasErrors) {
      toast.error('Bitte Eingaben prüfen');
      return;
    }
    save.mutate(buildInput(), {
      onSuccess: () => {
        toast.success(`${TITLE[kind]}-Konfiguration gespeichert`);
        setBindPassword('');
        setClearPassword(false);
      },
      onError: (e) => toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) }),
    });
  };

  const onTest = () => {
    setShowErrors(true);
    if (hasErrors) {
      toast.error('Bitte Eingaben prüfen');
      return;
    }
    test.mutate({
      config: buildInput(),
      ...(testUser.trim() ? { username: testUser.trim(), password: testPassword } : {}),
    });
  };

  const changePort = (security: LdapSecurity) => {
    // Standardports beim Wechsel mitziehen
    const port = security === 'ldaps' && cfg.port === 389 ? 636 : security === 'starttls' && cfg.port === 636 ? 389 : cfg.port;
    setCfg((c) => ({ ...c, security, port }));
  };

  return (
    <form
      className="grid max-w-5xl gap-6"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <Card>
        <CardHeader
          title={`${TITLE[kind]}-Anmeldung`}
          description={kind === 'ad'
            ? 'Anmeldung mit Windows-Domänenkonten. Neue Benutzer werden beim ersten Login als normale Benutzer angelegt.'
            : 'Anmeldung über einen LDAP-Verzeichnisdienst. Neue Benutzer werden beim ersten Login als normale Benutzer angelegt.'}
          actions={
            <div className="flex items-center gap-2">
              {view?.updatedAt && <span className="text-xs text-muted-foreground">Gespeichert {formatDateTimeDE(view.updatedAt)}</span>}
              <Badge variant={view?.enabled ? 'success' : 'neutral'}>{view?.enabled ? 'aktiv' : 'inaktiv'}</Badge>
            </div>
          }
        />
        <CardContent className="space-y-6">
          <div className="flex items-center gap-3">
            <Switch id={`${kind}-enabled`} checked={cfg.enabled} onCheckedChange={(c) => set('enabled', c)} />
            <Label htmlFor={`${kind}-enabled`}>{TITLE[kind]}-Anmeldung aktivieren</Label>
          </div>

          <fieldset className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
            <legend className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Verbindung</legend>
            <Field label="Server" htmlFor={`${kind}-host`} error={err('host')} hint={kind === 'ad' ? 'z. B. dc01.firma.local' : 'z. B. ldap.firma.at'}>
              <Input id={`${kind}-host`} value={cfg.host} onChange={(e) => set('host', e.target.value)} aria-invalid={!!err('host')} autoComplete="off" />
            </Field>
            <Field label="Port" htmlFor={`${kind}-port`} error={err('port')}>
              <Input id={`${kind}-port`} type="number" min={1} max={65535} className="tabular-nums" value={cfg.port}
                onChange={(e) => set('port', Math.round(Number(e.target.value)) || 0)} aria-invalid={!!err('port')} />
            </Field>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Verschlüsselung</Label>
              <div className="flex flex-wrap items-center gap-4">
                <Segmented<LdapSecurity>
                  aria-label="Verschlüsselung"
                  value={cfg.security}
                  onChange={changePort}
                  options={[{ value: 'ldaps', label: 'LDAPS (TLS)' }, { value: 'starttls', label: 'StartTLS' }]}
                />
                <div className="flex items-center gap-2">
                  <Switch id={`${kind}-verify`} checked={cfg.rejectUnauthorized} onCheckedChange={(c) => set('rejectUnauthorized', c)} />
                  <Label htmlFor={`${kind}-verify`}>Zertifikat prüfen</Label>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">Unverschlüsselte Verbindungen werden nicht unterstützt.</p>
              {!cfg.rejectUnauthorized && (
                <Alert variant="warning" className="mt-2">Ohne Zertifikatsprüfung sind Verbindungen anfällig für Man-in-the-Middle-Angriffe. Nur für Tests verwenden.</Alert>
              )}
            </div>
            <Field className="sm:col-span-2" label="CA-Zertifikat (optional, PEM)" htmlFor={`${kind}-ca`} error={err('caCert')} hint="Nur nötig, wenn das Serverzertifikat von einer internen CA stammt.">
              <Textarea id={`${kind}-ca`} rows={4} className="font-mono text-xs" placeholder="-----BEGIN CERTIFICATE-----" value={cfg.caCert}
                onChange={(e) => set('caCert', e.target.value)} aria-invalid={!!err('caCert')} spellCheck={false} />
            </Field>
            <Field label="Timeout (ms)" htmlFor={`${kind}-timeout`} error={err('timeoutMs')}>
              <Input id={`${kind}-timeout`} type="number" min={1000} max={60000} step={500} className="w-32 tabular-nums" value={cfg.timeoutMs}
                onChange={(e) => set('timeoutMs', Math.round(Number(e.target.value)) || 0)} aria-invalid={!!err('timeoutMs')} />
            </Field>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Verzeichnis & Bind</legend>
            <Field className="sm:col-span-2" label="Base DN" htmlFor={`${kind}-base`} error={err('baseDn')} hint={kind === 'ad' ? 'z. B. DC=firma,DC=local' : 'z. B. ou=people,dc=firma,dc=at'}>
              <Input id={`${kind}-base`} value={cfg.baseDn} onChange={(e) => set('baseDn', e.target.value)} aria-invalid={!!err('baseDn')} autoComplete="off" />
            </Field>
            <Field label="Bind DN" htmlFor={`${kind}-binddn`} hint={kind === 'ad' ? 'z. B. CN=svc-zeit,OU=Service,DC=firma,DC=local' : 'Dienstkonto für die Benutzersuche'}>
              <Input id={`${kind}-binddn`} value={cfg.bindDn} onChange={(e) => set('bindDn', e.target.value)} autoComplete="off" />
            </Field>
            <Field
              label="Bind-Passwort"
              htmlFor={`${kind}-bindpw`}
              hint={view?.hasBindPassword ? 'Ein Passwort ist gespeichert. Leer lassen = unverändert.' : 'Noch kein Passwort gespeichert.'}
            >
              <div className="flex items-center gap-2">
                <Input id={`${kind}-bindpw`} type="password" autoComplete="new-password" value={bindPassword} disabled={clearPassword}
                  placeholder={view?.hasBindPassword ? '•••••••• (gespeichert)' : ''} onChange={(e) => setBindPassword(e.target.value)} />
                {view?.hasBindPassword && <Badge variant="success">gespeichert</Badge>}
              </div>
              {view?.hasBindPassword && (
                <label className="mt-2 flex items-center gap-2 text-[13px]">
                  <Checkbox checked={clearPassword} onChange={(e) => { setClearPassword(e.target.checked); if (e.target.checked) setBindPassword(''); }} />
                  Gespeichertes Passwort löschen
                </label>
              )}
            </Field>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Benutzersuche</legend>
            <Field className="sm:col-span-2" label="Benutzer-Suchfilter" htmlFor={`${kind}-filter`} error={err('userFilter')} hint="Platzhalter {{username}} wird durch den (escapten) Anmeldenamen ersetzt.">
              <Input id={`${kind}-filter`} className="font-mono text-[13px]" value={cfg.userFilter} onChange={(e) => set('userFilter', e.target.value)} aria-invalid={!!err('userFilter')} spellCheck={false} />
            </Field>
            <Field label="Benutzername-Attribut" htmlFor={`${kind}-uattr`} error={err('usernameAttribute')}>
              <Input id={`${kind}-uattr`} className="font-mono text-[13px]" value={cfg.usernameAttribute} onChange={(e) => set('usernameAttribute', e.target.value)} aria-invalid={!!err('usernameAttribute')} />
            </Field>
            <Field label="E-Mail-Attribut" htmlFor={`${kind}-mattr`}>
              <Input id={`${kind}-mattr`} className="font-mono text-[13px]" value={cfg.emailAttribute} onChange={(e) => set('emailAttribute', e.target.value)} />
            </Field>
            <Field className="sm:col-span-2" label="Gruppenfilter (optional)" htmlFor={`${kind}-group`} hint="z. B. (memberOf=CN=Zeiterfassung,OU=Gruppen,DC=firma,DC=local) oder Gruppensuche mit {{dn}}, z. B. (&(objectClass=groupOfNames)(cn=zeiterfassung)(member={{dn}})). Siehe docs/LDAP.md.">
              <Input id={`${kind}-group`} className="font-mono text-[13px]" value={cfg.groupFilter} onChange={(e) => set('groupFilter', e.target.value)} spellCheck={false} />
            </Field>
          </fieldset>

          {save.error instanceof ApiError && (
            <Alert variant="danger" title={save.error.message}>
              {save.error.detailMessages.length > 0 && <ul className="list-disc pl-4">{save.error.detailMessages.map((m) => <li key={m}>{m}</li>)}</ul>}
            </Alert>
          )}
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={save.isPending}><Save /> Speichern</Button>
        </CardFooter>
      </Card>

      <Card>
        <CardHeader
          title="Verbindung testen"
          description="Testet die oben eingegebenen (auch ungespeicherten) Werte. Optional mit Test-Benutzer, um Suche und Anmeldung zu prüfen."
        />
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Test-Benutzer (optional)" htmlFor={`${kind}-tuser`}>
              <Input id={`${kind}-tuser`} autoComplete="off" value={testUser} onChange={(e) => setTestUser(e.target.value)} />
            </Field>
            <Field label="Test-Passwort" htmlFor={`${kind}-tpw`} hint="Wird nicht gespeichert.">
              <Input id={`${kind}-tpw`} type="password" autoComplete="off" value={testPassword} disabled={!testUser.trim()}
                onChange={(e) => setTestPassword(e.target.value)} />
            </Field>
          </div>
          {test.error && (
            <Alert variant="danger" title="Test fehlgeschlagen">
              {errorMessage(test.error)}
              {test.error instanceof ApiError && test.error.detailMessages.length > 0 && (
                <ul className="mt-1 list-disc pl-4">{test.error.detailMessages.map((m) => <li key={m}>{m}</li>)}</ul>
              )}
            </Alert>
          )}
          {test.data && (
            <div className="space-y-2" aria-live="polite">
              <Alert variant={test.data.ok ? 'success' : 'danger'} title={test.data.ok ? 'Verbindungstest erfolgreich' : 'Verbindungstest fehlgeschlagen'} />
              <ol className="divide-y divide-border rounded-lg border border-border">
                {test.data.steps.map((s, i) => (
                  <li key={i} className="flex items-start gap-2.5 px-3 py-2 text-sm">
                    {s.ok
                      ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="erfolgreich" />
                      : <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-label="fehlgeschlagen" />}
                    <div className="min-w-0">
                      <p className="font-medium">{s.name}</p>
                      {s.message && <p className="break-words text-[13px] text-muted-foreground">{s.message}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </CardContent>
        <CardFooter>
          <Button variant="secondary" onClick={onTest} loading={test.isPending}><PlugZap /> Verbindung testen</Button>
        </CardFooter>
      </Card>
    </form>
  );
}
