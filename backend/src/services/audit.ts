/**
 * Audit-Log. details darf keine sensiblen Daten enthalten (Passwörter, Tokens,
 * E-Mail-Adressen, Arbeitszeitdaten) – solche Schlüssel werden zusätzlich herausgefiltert.
 */
import type { Request } from 'express';
import type { AuditLogEntry } from '@azb/shared';
import { db, tbl } from '../db/knex';
import { logger, describeError } from '../logger';
import { clientIp } from '../auth/sessions';

const SENSITIVE_KEY = /pass|secret|token|cookie|email|mail|note|payload|key|interval|absence|date|^from$|^to$|start|end|time|day|month|year/i;
/** Werte, die wie Datum/Uhrzeit aussehen, gelten als Arbeitszeitdaten und werden nie protokolliert */
const SENSITIVE_VALUE = /\d{4}-\d{2}(-\d{2})?|\b\d{1,2}:\d{2}\b|\d{1,2}\.\d{1,2}\.\d{2,4}|@/;
const MAX_DETAILS_LEN = 2000;

function sanitize(details?: Record<string, unknown>): string | null {
  if (!details) return null;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (SENSITIVE_KEY.test(k)) continue;
    if (typeof v === 'string') {
      if (!SENSITIVE_VALUE.test(v)) clean[k] = v.slice(0, 200);
    } else if (v === null || typeof v === 'number' || typeof v === 'boolean') {
      clean[k] = v;
    } else if (Array.isArray(v) && v.every((x) => typeof x === 'number' || typeof x === 'boolean' || (typeof x === 'string' && !SENSITIVE_VALUE.test(x)))) {
      clean[k] = v.slice(0, 20);
    }
  }
  const json = JSON.stringify(clean);
  return json.length > MAX_DETAILS_LEN ? json.slice(0, MAX_DETAILS_LEN) : json;
}

async function writeAudit(
  actorUserId: number | null,
  ip: string | null,
  action: string,
  target?: { type: string; id: string | number },
  details?: Record<string, unknown>,
): Promise<void> {
  try {
    await db(tbl('audit_logs')).insert({
      actor_user_id: actorUserId,
      action: action.slice(0, 64),
      target_type: target ? target.type.slice(0, 32) : null,
      target_id: target ? String(target.id).slice(0, 64) : null,
      ip,
      details: sanitize(details),
      created_at: new Date(),
    });
  } catch (err) {
    logger.error({ err: describeError(err), action }, 'Audit-Eintrag konnte nicht geschrieben werden');
  }
}

/** Schreibt einen Audit-Eintrag (Akteur = req.user). Wirft nie (Fehler werden nur geloggt). */
export async function audit(
  req: Request | null,
  action: string,
  target?: { type: string; id: string | number },
  details?: Record<string, unknown>,
): Promise<void> {
  await writeAudit(req?.user?.id ?? null, req ? clientIp(req) : null, action, target, details);
}

/** Audit mit explizitem Akteur (z. B. beim Login, bevor req.user gesetzt ist). */
export async function auditAs(
  req: Request | null,
  actorUserId: number | null,
  action: string,
  target?: { type: string; id: string | number },
  details?: Record<string, unknown>,
): Promise<void> {
  await writeAudit(actorUserId, req ? clientIp(req) : null, action, target, details);
}

export async function listAuditLogs(limit: number, offset: number): Promise<{ items: AuditLogEntry[]; total: number }> {
  const totalRow = await db(tbl('audit_logs')).count<{ c: number }[]>({ c: '*' });
  const rows = await db(`${tbl('audit_logs')} as a`)
    .leftJoin(`${tbl('users')} as u`, 'u.id', 'a.actor_user_id')
    .select('a.id', 'a.created_at', 'a.actor_user_id', 'u.username as actor_username', 'a.action', 'a.target_type', 'a.target_id', 'a.ip', 'a.details')
    .orderBy('a.id', 'desc')
    .limit(limit)
    .offset(offset);
  const items: AuditLogEntry[] = rows.map((r: Record<string, unknown>) => {
    let details: Record<string, unknown> | null = null;
    if (typeof r.details === 'string' && r.details) {
      try {
        details = JSON.parse(r.details) as Record<string, unknown>;
      } catch {
        details = null;
      }
    }
    return {
      id: Number(r.id),
      createdAt: new Date(r.created_at as string).toISOString(),
      actorUserId: r.actor_user_id === null ? null : Number(r.actor_user_id),
      actorUsername: (r.actor_username as string | null) ?? null,
      action: String(r.action),
      targetType: (r.target_type as string | null) ?? null,
      targetId: (r.target_id as string | null) ?? null,
      ip: (r.ip as string | null) ?? null,
      details,
    };
  });
  return { items, total: Number(totalRow[0]?.c ?? 0) };
}
