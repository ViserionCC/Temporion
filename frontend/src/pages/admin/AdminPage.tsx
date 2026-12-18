import { useSearchParams } from 'react-router';
import { FileSpreadsheet, Network, Palette, ScrollText, Server, Users } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/ui/page-header';
import { UsersTab } from './UsersTab';
import { SystemTab } from './SystemTab';
import { LdapTab } from './LdapTab';
import { AuditTab } from './AuditTab';
import { BrandingTab } from './BrandingTab';
import { TemplatesCard } from '../TemplatesCard';

const TABS = ['benutzer', 'system', 'ldap', 'ad', 'erscheinungsbild', 'vorlagen', 'audit'] as const;

export function AdminPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t === params.get('tab')) ?? 'benutzer';
  return (
    <div>
      <PageHeader title="Administration" description="Benutzer, Systemeinstellungen, Verzeichnisdienste und Protokoll. Arbeitszeitdaten anderer Benutzer sind hier nicht einsehbar." />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="benutzer"><Users /> Benutzer</TabsTrigger>
          <TabsTrigger value="system"><Server /> System</TabsTrigger>
          <TabsTrigger value="ldap"><Network /> LDAP</TabsTrigger>
          <TabsTrigger value="ad"><Network /> Active Directory</TabsTrigger>
          <TabsTrigger value="erscheinungsbild"><Palette /> Erscheinungsbild</TabsTrigger>
          <TabsTrigger value="vorlagen"><FileSpreadsheet /> Vorlagen</TabsTrigger>
          <TabsTrigger value="audit"><ScrollText /> Audit-Log</TabsTrigger>
        </TabsList>
        <TabsContent value="benutzer"><UsersTab /></TabsContent>
        <TabsContent value="system"><SystemTab /></TabsContent>
        <TabsContent value="ldap"><LdapTab kind="ldap" /></TabsContent>
        <TabsContent value="ad"><LdapTab kind="ad" /></TabsContent>
        <TabsContent value="erscheinungsbild"><BrandingTab /></TabsContent>
        <TabsContent value="vorlagen"><div className="max-w-4xl"><TemplatesCard /></div></TabsContent>
        <TabsContent value="audit"><AuditTab /></TabsContent>
      </Tabs>
    </div>
  );
}

export default AdminPage;
