import { useSearchParams } from 'react-router';
import { Clock, KeyRound, ShieldCheck, SlidersHorizontal, User } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/ui/page-header';
import { Alert } from '@/components/ui/alert';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useSettings } from '@/hooks/useSettings';
import { errorMessage } from '@/lib/api';
import { ProfileTab } from './ProfileTab';
import { PasswordTab } from './PasswordTab';
import { WorktimeTab } from './WorktimeTab';
import { KeysTab } from './KeysTab';
import { AdvancedTab } from './AdvancedTab';

const TABS = ['profil', 'passwort', 'arbeitszeit', 'erweitert', 'schluessel'] as const;

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t === params.get('tab')) ?? 'profil';
  const { data: settings, isPending, error } = useSettings();

  return (
    <div>
      <PageHeader title="Einstellungen" description="Profil, Sicherheit und Arbeitszeitmodell." />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="profil"><User /> Profil</TabsTrigger>
          <TabsTrigger value="passwort"><KeyRound /> Passwort</TabsTrigger>
          <TabsTrigger value="arbeitszeit"><Clock /> Arbeitszeit</TabsTrigger>
          <TabsTrigger value="erweitert"><SlidersHorizontal /> Erweitert</TabsTrigger>
          <TabsTrigger value="schluessel"><ShieldCheck /> Schlüssel</TabsTrigger>
        </TabsList>
        <TabsContent value="profil"><ProfileTab /></TabsContent>
        <TabsContent value="passwort"><PasswordTab /></TabsContent>
        <TabsContent value="arbeitszeit">
          {settings ? <WorktimeTab settings={settings} /> : isPending ? <PageSkeleton /> : <Alert variant="danger">{errorMessage(error)}</Alert>}
        </TabsContent>
        <TabsContent value="erweitert">
          {settings ? <AdvancedTab settings={settings} /> : isPending ? <PageSkeleton /> : <Alert variant="danger">{errorMessage(error)}</Alert>}
        </TabsContent>
        <TabsContent value="schluessel"><KeysTab /></TabsContent>
      </Tabs>
    </div>
  );
}

export default SettingsPage;
