import { useEffect, useRef, useState } from 'react';
import { Check, ImageUp, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ACCENT_PRESETS, DEFAULT_APP_NAME, DEFAULT_SETTINGS } from '@azb/shared';
import { accentForeground, isHexColor } from '@/lib/color';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { logoUrl, useBranding, useSaveBranding } from '@/hooks/useBranding';

const MAX_LOGO = 512 * 1024;

export function BrandingTab() {
  const { data: branding } = useBranding();
  const save = useSaveBranding();
  const fileRef = useRef<HTMLInputElement>(null);
  const saved = branding?.accentColor ?? null;
  const [hex, setHex] = useState(DEFAULT_SETTINGS.accentColor);
  useEffect(() => { if (saved) setHex(saved); }, [saved]);
  const valid = isHexColor(hex);
  const dirty = valid && hex.toLowerCase() !== (saved ?? '');
  const url = logoUrl(branding);
  const savedName = branding?.appName ?? DEFAULT_APP_NAME;
  const [name, setName] = useState(DEFAULT_APP_NAME);
  useEffect(() => { setName(savedName); }, [savedName]);
  const nameValid = name.trim().length >= 1 && name.trim().length <= 40 && !/[<>\u0000-\u001f]/.test(name);
  const nameDirty = nameValid && name.trim() !== savedName;

  const onLogo = (f: File | undefined) => {
    if (!f) return;
    if (!/\.(png|jpe?g|webp)$/i.test(f.name)) return void toast.error('Erlaubt sind PNG, JPEG und WebP.');
    if (f.size > MAX_LOGO) return void toast.error('Das Logo ist zu groß (max. 512 KB).');
    save.uploadLogo.mutate(f, {
      onSuccess: () => toast.success('Logo gespeichert'),
      onError: (e) => toast.error('Logo konnte nicht gespeichert werden', { description: errorMessage(e) }),
    });
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <div className="grid max-w-3xl gap-6">
      <Card>
        <CardHeader title="Name" description={`Erscheint in der Navigation, auf der Anmeldeseite und im Browser-Tab. Standard: ${DEFAULT_APP_NAME}.`} />
        <CardContent>
          <Label htmlFor="app-name">Anwendungsname</Label>
          <Input id="app-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className="mt-1.5 max-w-sm" />
        </CardContent>
        <CardFooter>
          <Button disabled={!nameDirty} loading={save.appName.isPending}
            onClick={() => save.appName.mutate(name.trim(), { onSuccess: () => toast.success('Name gespeichert'), onError: (e) => toast.error(errorMessage(e)) })}>Speichern</Button>
          <Button variant="ghost" disabled={savedName === DEFAULT_APP_NAME} loading={save.appName.isPending}
            onClick={() => save.appName.mutate(null, { onSuccess: () => toast.success('Auf Standard zurückgesetzt') })}>Zurücksetzen</Button>
        </CardFooter>
      </Card>

      <Card>
        <CardHeader title="Standard-Akzentfarbe" description="Gilt für alle Benutzer und die Anmeldeseite." />
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Farbvorlagen">
            {ACCENT_PRESETS.map((p) => {
              const active = p.value.toLowerCase() === hex.toLowerCase();
              return (
                <button key={p.value} type="button" role="radio" aria-checked={active} aria-label={p.name} title={p.name}
                  onClick={() => setHex(p.value)}
                  className={cn('flex size-9 items-center justify-center rounded-full border-2 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'scale-105 border-foreground/70' : 'border-transparent hover:scale-105')}
                  style={{ backgroundColor: p.value, color: accentForeground(p.value) }}>
                  {active && <Check className="size-4" />}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input aria-label="Farbwähler" type="color" value={valid ? hex : DEFAULT_SETTINGS.accentColor} onChange={(e) => setHex(e.target.value)}
              className="h-9 w-12 cursor-pointer rounded-md border border-border bg-surface p-0.5" />
            <Label htmlFor="brand-hex">HEX</Label>
            <Input id="brand-hex" className="w-28 font-mono uppercase" maxLength={7} value={hex} aria-invalid={!valid || undefined}
              onChange={(e) => setHex(e.target.value)} />
            <span className="rounded-md px-3 py-1.5 text-xs font-medium" style={valid ? { backgroundColor: hex, color: accentForeground(hex) } : undefined}>Vorschau</span>
          </div>
          {!valid && <p className="text-xs text-danger">Bitte eine Farbe im Format #RRGGBB eingeben.</p>}
        </CardContent>
        <CardFooter>
          <Button disabled={!dirty} loading={save.accent.isPending}
            onClick={() => save.accent.mutate(hex.toLowerCase(), {
              onSuccess: () => toast.success('Standard-Akzentfarbe gespeichert'),
              onError: (e) => toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) }),
            })}>Speichern</Button>
          <Button variant="ghost" disabled={!saved} loading={save.accent.isPending}
            onClick={() => save.accent.mutate(null, { onSuccess: () => toast.success('Auf Standard zurückgesetzt') })}>Zurücksetzen</Button>
        </CardFooter>
      </Card>

      <Card>
        <CardHeader title="Logo" description="Wird in der Navigation und auf der Anmeldeseite angezeigt. PNG, JPEG oder WebP, höchstens 512 KB. SVG-Dateien sind aus Sicherheitsgründen nicht erlaubt. Ohne eigenes Logo wird das mitgelieferte verwendet." />
        <CardContent className="space-y-3">
          <div className="flex h-24 items-center justify-center rounded-lg border border-border bg-muted/40 p-3">
            <img src={url} alt={branding?.hasLogo ? 'Aktuelles Logo' : 'Standard-Logo'} className="max-h-full max-w-full object-contain" />
          </div>
        </CardContent>
        <CardFooter>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => onLogo(e.target.files?.[0])} />
          <Button variant="secondary" loading={save.uploadLogo.isPending} onClick={() => fileRef.current?.click()}><ImageUp /> Logo hochladen</Button>
          {branding?.hasLogo && (
            <Button variant="danger-ghost" loading={save.removeLogo.isPending}
              onClick={() => save.removeLogo.mutate(undefined, { onSuccess: () => toast.success('Logo entfernt') })}><Trash2 /> Entfernen</Button>
          )}
        </CardFooter>
      </Card>
    </div>
  );
}
