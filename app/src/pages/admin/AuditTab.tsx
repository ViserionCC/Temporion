import { useState } from 'react';
import { ChevronLeft, ChevronRight, ScrollText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { useAuditLogs } from '@/hooks/useAdmin';
import { errorMessage } from '@/lib/api';
import { formatDateTimeDE } from '@/lib/utils';

function detailsText(d: Record<string, unknown> | null): string {
  if (!d) return '';
  return Object.entries(d)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

export function AuditTab() {
  const [limit, setLimit] = useState(25);
  const [page, setPage] = useState(0);
  const { data, isPending, error, isFetching } = useAuditLogs(limit, page * limit);
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / limit));

  if (error) return <Alert variant="danger" title="Audit-Log konnte nicht geladen werden">{errorMessage(error)}</Alert>;

  return (
    <Card className="overflow-hidden">
      {isPending ? (
        <div className="space-y-2 p-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-8" />)}</div>
      ) : !data?.items.length ? (
        <EmptyState icon={ScrollText} title="Keine Protokolleinträge" />
      ) : (
        <div className={isFetching ? 'opacity-70' : undefined}>
          <Table>
            <THead>
              <TR className="border-0">
                <TH>Zeitpunkt</TH>
                <TH>Benutzer</TH>
                <TH>Aktion</TH>
                <TH>Ziel</TH>
                <TH>IP</TH>
                <TH>Details</TH>
              </TR>
            </THead>
            <TBody>
              {data.items.map((e) => (
                <TR key={e.id}>
                  <TD className="whitespace-nowrap tabular-nums">{formatDateTimeDE(e.createdAt)}</TD>
                  <TD>{e.actorUsername ?? (e.actorUserId ? `#${e.actorUserId}` : <span className="text-muted-foreground">System</span>)}</TD>
                  <TD><Badge variant="outline" className="font-mono">{e.action}</Badge></TD>
                  <TD className="whitespace-nowrap text-muted-foreground">{e.targetType ? `${e.targetType}${e.targetId ? ` #${e.targetId}` : ''}` : '–'}</TD>
                  <TD className="whitespace-nowrap font-mono text-xs text-muted-foreground">{e.ip ?? '–'}</TD>
                  <TD className="max-w-96 truncate text-xs text-muted-foreground" title={detailsText(e.details)}>{detailsText(e.details)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-[13px] text-muted-foreground">
        <span className="tabular-nums">
          {total ? `${page * limit + 1}–${Math.min(total, (page + 1) * limit)} von ${total}` : '0 Einträge'}
        </span>
        <div className="flex items-center gap-2">
          <Select
            aria-label="Einträge pro Seite"
            className="h-8 w-24"
            value={String(limit)}
            onValueChange={(v) => { setLimit(Number(v)); setPage(0); }}
            options={[25, 50, 100].map((n) => ({ value: String(n), label: `${n} / Seite` }))}
          />
          <Button variant="secondary" size="icon-sm" aria-label="Vorherige Seite" disabled={page === 0} onClick={() => setPage((p) => p - 1)}><ChevronLeft /></Button>
          <span className="tabular-nums">Seite {page + 1} / {pages}</span>
          <Button variant="secondary" size="icon-sm" aria-label="Nächste Seite" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}><ChevronRight /></Button>
        </div>
      </div>
    </Card>
  );
}
