import { useSearchParams } from '@/lib/router';
import { Building2, FileSpreadsheet, Network, Palette, ScrollText, Server, Users } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/components/ui/page-header';
import { useAuth } from '@/providers/AuthProvider';
import { OrganizationsTab } from './OrganizationsTab';
import { UsersTab } from './UsersTab';
import { SystemTab } from './SystemTab';
import { LdapTab } from './LdapTab';
import { AuditTab } from './AuditTab';
import { BrandingTab } from './BrandingTab';
import { TemplatesCard } from '../TemplatesCard';

const TABS = ['benutzer', 'unternehmen', 'system', 'ldap', 'ad', 'erscheinungsbild', 'vorlagen', 'audit'] as const;

export function AdminPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  // Organisationsadmins verwalten ausschließlich die Vorlagen ihres Unternehmens
  if (user?.role !== 'admin') {
    return (
      <div>
        <PageHeader title="Administration" description="Vorlagen für den Export verwalten." />
        <div className="max-w-4xl"><TemplatesCard /></div>
      </div>
    );
  }
  const tab = TABS.find((t) => t === params.get('tab')) ?? 'benutzer';
  return (
    <div>
      <PageHeader title="Administration" description="Benutzer, Systemeinstellungen, Verzeichnisdienste und Protokoll. Arbeitszeitdaten anderer Benutzer sind hier nicht einsehbar." />
      <Tabs value={tab} onValueChange={(v) => setParams({ tab: v }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="benutzer"><Users /> Benutzer</TabsTrigger>
          <TabsTrigger value="unternehmen"><Building2 /> Unternehmen</TabsTrigger>
          <TabsTrigger value="system"><Server /> System</TabsTrigger>
          <TabsTrigger value="ldap"><Network /> LDAP</TabsTrigger>
          <TabsTrigger value="ad"><Network /> Active Directory</TabsTrigger>
          <TabsTrigger value="erscheinungsbild"><Palette /> Erscheinungsbild</TabsTrigger>
          <TabsTrigger value="vorlagen"><FileSpreadsheet /> Vorlagen</TabsTrigger>
          <TabsTrigger value="audit"><ScrollText /> Audit-Log</TabsTrigger>
        </TabsList>
        <TabsContent value="benutzer"><UsersTab /></TabsContent>
        <TabsContent value="unternehmen"><OrganizationsTab /></TabsContent>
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
