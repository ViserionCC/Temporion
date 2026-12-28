/**
 * Audit-Log. details darf keine sensiblen Daten enthalten (Passwörter, Tokens,
 * E-Mail-Adressen, Arbeitszeitdaten) – solche Schlüssel werden zusätzlich herausgefiltert.
 */
import { count, desc, eq } from 'drizzle-orm';
import type { AuditLogEntry } from '@azb/shared';
import { auditLogs, db, users } from '../db';
import type { ReqCtx } from '../http/ctx';
import { logger, describeError } from '../logger';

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
    await db.insert(auditLogs).values({
      actorUserId,
      action: action.slice(0, 64),
      targetType: target ? target.type.slice(0, 32) : null,
      targetId: target ? String(target.id).slice(0, 64) : null,
      ip,
      details: sanitize(details),
      createdAt: new Date(),
    });
  } catch (err) {
    logger.error({ err: describeError(err), action }, 'Audit-Eintrag konnte nicht geschrieben werden');
  }
}

/** Schreibt einen Audit-Eintrag (Akteur = req.user). Wirft nie (Fehler werden nur geloggt). */
export async function audit(
  req: ReqCtx | null,
  action: string,
  target?: { type: string; id: string | number },
  details?: Record<string, unknown>,
): Promise<void> {
  await writeAudit(req?.user?.id ?? null, req?.ip ?? null, action, target, details);
}

/** Audit mit explizitem Akteur (z. B. beim Login, bevor req.user gesetzt ist). */
export async function auditAs(
  req: ReqCtx | null,
  actorUserId: number | null,
  action: string,
  target?: { type: string; id: string | number },
  details?: Record<string, unknown>,
): Promise<void> {
  await writeAudit(actorUserId, req?.ip ?? null, action, target, details);
}

export async function listAuditLogs(limit: number, offset: number): Promise<{ items: AuditLogEntry[]; total: number }> {
  const [totalRow] = await db.select({ c: count() }).from(auditLogs);
  const rows = await db
    .select({
      id: auditLogs.id,
      createdAt: auditLogs.createdAt,
      actorUserId: auditLogs.actorUserId,
      actorUsername: users.username,
      action: auditLogs.action,
      targetType: auditLogs.targetType,
      targetId: auditLogs.targetId,
      ip: auditLogs.ip,
      details: auditLogs.details,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .orderBy(desc(auditLogs.id))
    .limit(limit)
    .offset(offset);
  const items: AuditLogEntry[] = rows.map((r) => {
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
      createdAt: new Date(r.createdAt).toISOString(),
      actorUserId: r.actorUserId === null ? null : Number(r.actorUserId),
      actorUsername: r.actorUsername ?? null,
      action: r.action,
      targetType: r.targetType ?? null,
      targetId: r.targetId ?? null,
      ip: r.ip ?? null,
      details,
    };
  });
  return { items, total: Number(totalRow?.c ?? 0) };
}
