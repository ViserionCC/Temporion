import { toast } from 'sonner';
import { Alert } from '@/components/ui/alert';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Field } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { errorMessage } from '@/lib/api';
import { useFeatures } from '@/hooks/useFeatures';
import { useUpdateSettings } from '@/hooks/useSettings';
import type { UserSettings } from '@azb/shared';

type Choice = 'default' | 'on' | 'off';
const toChoice = (v: boolean | null): Choice => (v === null ? 'default' : v ? 'on' : 'off');
const fromChoice = (c: Choice): boolean | null => (c === 'default' ? null : c === 'on');

export function AdvancedTab({ settings }: { settings: UserSettings }) {
  const { org } = useFeatures();
  const upd = useUpdateSettings();
  const word = (b: boolean) => (b ? 'an' : 'aus');

  const set = (patch: Partial<Pick<UserSettings, 'featureCompTime' | 'featureOvertime'>>) =>
    upd.mutate(patch, {
      onSuccess: () => toast.success('Gespeichert'),
      onError: (e) => toast.error('Speichern fehlgeschlagen', { description: errorMessage(e) }),
    });

  const options = (orgValue: boolean) => [
    { value: 'default', label: `Standard der Organisation (${word(orgValue)})` },
    { value: 'on', label: 'Eingeschaltet' },
    { value: 'off', label: 'Ausgeschaltet' },
  ];

  return (
    <div className="max-w-3xl space-y-6">
      <Alert variant="info" title="Optionale Funktionen">
        Ihr Administrator legt fest, ob diese Funktionen standardmäßig verfügbar sind. Hier können Sie sie für sich selbst abweichend ein- oder ausschalten. Bereits erfasste Daten bleiben erhalten.
      </Alert>
      <Card>
        <CardHeader title="Zeitausgleich" description="Abwesenheitsart „Zeitausgleich“ bei der Erfassung (verbraucht Überstunden)." />
        <CardContent>
          <Field label="Zeitausgleich verwenden" htmlFor="adv-comp">
            <Select id="adv-comp" className="w-full max-w-sm" value={toChoice(settings.featureCompTime)} disabled={upd.isPending}
              onValueChange={(v) => set({ featureCompTime: fromChoice(v as Choice) })} options={options(org.compTime)} />
          </Field>
        </CardContent>
      </Card>
      <Card>
        <CardHeader title="Überstunden" description="Überstundenkonto, Über-/Minusstunden und Differenzen in Dashboard, Kalender, Monatsübersicht und Erfassung." />
        <CardContent>
          <Field label="Überstunden anzeigen" htmlFor="adv-ot">
            <Select id="adv-ot" className="w-full max-w-sm" value={toChoice(settings.featureOvertime)} disabled={upd.isPending}
              onValueChange={(v) => set({ featureOvertime: fromChoice(v as Choice) })} options={options(org.overtime)} />
          </Field>
        </CardContent>
      </Card>
    </div>
  );
}
