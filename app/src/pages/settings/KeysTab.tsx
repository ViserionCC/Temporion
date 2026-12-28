import { useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { Alert } from '@/components/ui/alert';
import { useAuth } from '@/providers/AuthProvider';
import { api, errorMessage, saveBlob } from '@/lib/api';

const MIN = 12;

export function KeysTab() {
  const { user } = useAuth();
  const needsPassword = user?.authSource === 'local';

  const [bPass, setBPass] = useState('');
  const [bConfirm, setBConfirm] = useState('');
  const [bPw, setBPw] = useState('');
  const backup = useMutation({
    mutationFn: () =>
      api<unknown>('/keys/backup', {
        method: 'POST',
        body: { passphrase: bPass, passphraseConfirm: bConfirm, ...(needsPassword ? { password: bPw } : {}) },
      }),
    onSuccess: (file) => {
      saveBlob(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }), `azb-schluessel-${user?.id ?? ''}.azbkey`);
      toast.success('Schlüsselsicherung heruntergeladen', { description: 'Bewahren Sie Datei und Passphrase getrennt und sicher auf.' });
      setBPass(''); setBConfirm(''); setBPw('');
    },
    onError: (e) => toast.error('Sicherung fehlgeschlagen', { description: errorMessage(e) }),
  });

  const fileRef = useRef<HTMLInputElement>(null);
  const [rFile, setRFile] = useState<{ name: string; content: unknown } | null>(null);
  const [rPass, setRPass] = useState('');
  const [rPw, setRPw] = useState('');
  const restore = useMutation({
    mutationFn: () =>
      api<{ restored: number; unchanged: number }>('/keys/restore', {
        method: 'POST',
        body: { file: rFile?.content, passphrase: rPass, ...(needsPassword ? { password: rPw } : {}) },
      }),
    onSuccess: (r) => {
      toast.success('Schlüssel wiederhergestellt', { description: `${r.restored} Schlüssel eingespielt, ${r.unchanged} waren bereits vorhanden.` });
      setRFile(null); setRPass(''); setRPw('');
      if (fileRef.current) fileRef.current.value = '';
    },
    onError: (e) => toast.error('Wiederherstellung fehlgeschlagen', { description: errorMessage(e) }),
  });

  const onFile = async (f: File | undefined) => {
    if (!f) return setRFile(null);
    if (f.size > 64 * 1024) return toast.error('Datei zu groß', { description: 'Das ist keine Schlüsselsicherung.' });
    try {
      setRFile({ name: f.name, content: JSON.parse(await f.text()) });
    } catch {
      setRFile(null);
      toast.error('Datei nicht lesbar', { description: 'Das ist keine gültige Schlüsselsicherung (.azbkey).' });
    }
  };

  const backupOk = bPass.length >= MIN && bPass === bConfirm && (!needsPassword || bPw.length > 0);
  const restoreOk = !!rFile && rPass.length > 0 && (!needsPassword || rPw.length > 0);
  const submit = (fn: () => void) => (e: FormEvent) => { e.preventDefault(); fn(); };

  return (
    <div className="grid max-w-3xl gap-6">
      <Alert variant="info" title="Quantensichere Schlüsselsicherung">
        Ihre Daten sind mit AES-256-GCM verschlüsselt. Die Sicherung nutzt ausschließlich symmetrische Verfahren (scrypt + AES-256-GCM, kein RSA/ECC),
        die nach heutigem Stand auch Quantencomputern standhalten. Die Sicherheit hängt dann an Ihrer Passphrase: lang und zufällig wählen.
        Ohne Sicherung und ohne den Master Key des Servers sind Ihre Daten nach einem Serververlust nicht wiederherstellbar.
      </Alert>

      <form onSubmit={submit(() => backup.mutate())} noValidate>
        <Card>
          <CardHeader title="Schlüssel herunterladen" description="Erzeugt eine verschlüsselte Datei (.azbkey) mit Ihren Datenschlüsseln." />
          <CardContent className="space-y-4">
            <Field label="Passphrase für die Sicherung" htmlFor="kb-pass" hint={`Mindestens ${MIN} Zeichen. Sie wird nirgends gespeichert.`}>
              <Input id="kb-pass" type="password" autoComplete="new-password" value={bPass} onChange={(e) => setBPass(e.target.value)} />
            </Field>
            <Field label="Passphrase bestätigen" htmlFor="kb-confirm" error={bConfirm && bConfirm !== bPass ? 'Die Passphrasen stimmen nicht überein.' : undefined}>
              <Input id="kb-confirm" type="password" autoComplete="new-password" value={bConfirm} onChange={(e) => setBConfirm(e.target.value)} />
            </Field>
            {needsPassword && (
              <Field label="Ihr Anmeldepasswort" htmlFor="kb-pw" hint="Zur Bestätigung.">
                <Input id="kb-pw" type="password" autoComplete="current-password" value={bPw} onChange={(e) => setBPw(e.target.value)} />
              </Field>
            )}
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={backup.isPending} disabled={!backupOk}><Download /> Schlüssel herunterladen</Button>
          </CardFooter>
        </Card>
      </form>

      <form onSubmit={submit(() => restore.mutate())} noValidate>
        <Card>
          <CardHeader title="Schlüssel wiederherstellen" description="Spielt Ihre Datenschlüssel aus einer Sicherung wieder ein, zum Beispiel nach Serverumzug oder Verlust des Master Keys." />
          <CardContent className="space-y-4">
            <Field label="Schlüsselsicherung (.azbkey)" htmlFor="kr-file">
              <Input id="kr-file" ref={fileRef} type="file" accept=".azbkey,application/json" onChange={(e) => void onFile(e.target.files?.[0])} />
            </Field>
            <Field label="Passphrase der Sicherung" htmlFor="kr-pass">
              <Input id="kr-pass" type="password" autoComplete="off" value={rPass} onChange={(e) => setRPass(e.target.value)} />
            </Field>
            {needsPassword && (
              <Field label="Ihr Anmeldepasswort" htmlFor="kr-pw">
                <Input id="kr-pw" type="password" autoComplete="current-password" value={rPw} onChange={(e) => setRPw(e.target.value)} />
              </Field>
            )}
            <p className="text-[13px] text-muted-foreground">
              Die Sicherung gilt nur für dieses Konto. Ein vorhandener, abweichender Schlüssel wird nie überschrieben.
            </p>
          </CardContent>
          <CardFooter>
            <Button type="submit" variant="secondary" loading={restore.isPending} disabled={!restoreOk}><Upload /> Wiederherstellen</Button>
          </CardFooter>
        </Card>
      </form>
    </div>
  );
}
