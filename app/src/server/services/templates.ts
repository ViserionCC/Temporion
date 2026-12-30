/**
 * Excel-Vorlagen. Eine Vorlage gehört einem Unternehmen oder gilt für alle (organization_id NULL).
 *  - manageScope: Systemadministratoren verwalten alle, Organisationsadmins nur die des eigenen Unternehmens.
 *  - exportScope: Benutzer wählen im Export gemeinsame und eigene Vorlagen, ändern können sie sie nicht.
 * Jeder Zugriff braucht einen Scope; fremde Vorlagen verhalten sich wie nicht vorhandene (404).
 * Datei und Zuordnung sind mit dem Systemschlüssel verschlüsselt (AAD enthält Tabelle, ID und Feld).
 */
import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { affectedRows, db, orgTemplates } from '../db';
import { systemDecrypt, systemEncrypt } from '../crypto';
import { Errors } from '../errors';
import type { TemplateMapping } from '../excel/bridge';
import type { AuthUser } from '../http/ctx';
import { assertOrganization } from './organizations';

export const MAX_TEMPLATES = 20;
export const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

/** WHERE-Bedingung, die den Zugriff auf erlaubte Vorlagen einschränkt. */
export type TemplateScope = SQL;
type Actor = Pick<AuthUser, 'role' | 'organizationId'>;

const ofOrganization = (id: number | null): SQL => (id === null ? isNull(orgTemplates.organizationId) : eq(orgTemplates.organizationId, id));

export function manageScope(user: Actor): TemplateScope {
  if (user.role === 'admin') return sql`1 = 1`;
  if (user.role === 'org_admin' && user.organizationId !== null) return ofOrganization(user.organizationId);
  throw Errors.forbidden();
}

export function exportScope(user: Actor): TemplateScope {
  return user.organizationId === null ? ofOrganization(null) : or(ofOrganization(null), ofOrganization(user.organizationId))!;
}

const aadPayload = (id: string) => `org_templates:${id}:payload`;
const aadFile = (id: string) => `org_templates:${id}:file`;

interface Payload {
  name: string;
  mapping: TemplateMapping | null;
}
type Row = typeof orgTemplates.$inferSelect;

export interface TemplateSummary {
  id: string;
  name: string;
  hasMapping: boolean;
  updatedAt: string;
  /** null = für alle Unternehmen */
  organizationId: number | null;
}
export interface TemplateDetail extends TemplateSummary {
  mapping: TemplateMapping | null;
}

function toDetail(r: Row): TemplateDetail {
  const p = JSON.parse(systemDecrypt(r.payloadEnc, aadPayload(r.id))) as Payload;
  return { id: r.id, name: p.name, hasMapping: p.mapping !== null, mapping: p.mapping, updatedAt: new Date(r.updatedAt).toISOString(), organizationId: r.organizationId };
}

/** Vorlagen im Scope. Mit `onlyReady` nur solche mit gespeicherter Zuordnung (Auswahl im Export). */
export async function listTemplates(scope: TemplateScope, onlyReady = false): Promise<TemplateSummary[]> {
  const rows = await db.select().from(orgTemplates).where(scope).orderBy(asc(orgTemplates.createdAt));
  const out: TemplateSummary[] = [];
  for (const r of rows) {
    const { mapping: _m, ...s } = toDetail(r);
    if (!onlyReady || s.hasMapping) out.push(s);
  }
  return out;
}

async function findRow(id: string, scope: TemplateScope): Promise<Row> {
  const [row] = await db.select().from(orgTemplates).where(and(eq(orgTemplates.id, id), scope)).limit(1);
  if (!row) throw Errors.notFound('Vorlage nicht gefunden.');
  return row;
}

export async function getTemplate(id: string, scope: TemplateScope): Promise<TemplateDetail> {
  return toDetail(await findRow(id, scope));
}

export async function getTemplateFile(id: string, scope: TemplateScope): Promise<Buffer> {
  const row = await findRow(id, scope);
  return Buffer.from(systemDecrypt(row.fileEnc, aadFile(id)), 'base64');
}

/** Organisationsadmins legen immer im eigenen Unternehmen an; Systemadministratoren wählen eines oder null (= für alle). */
export async function createTemplate(user: AuthUser, name: string, file: Buffer, requested: number | null = null): Promise<TemplateDetail> {
  const scope = manageScope(user);
  if (user.role !== 'admin' && requested !== null && requested !== user.organizationId) throw Errors.forbidden();
  const organizationId = user.role === 'admin' ? requested : user.organizationId;
  if (organizationId !== null) await assertOrganization(organizationId);
  const [total] = await db.select({ c: count() }).from(orgTemplates).where(ofOrganization(organizationId));
  if (Number(total?.c ?? 0) >= MAX_TEMPLATES) {
    throw Errors.validation(`Es sind höchstens ${MAX_TEMPLATES} Vorlagen je Unternehmen möglich.`);
  }
  const id = randomUUID();
  const now = new Date();
  await db.insert(orgTemplates).values({
    id,
    payloadEnc: systemEncrypt(JSON.stringify({ name, mapping: null } satisfies Payload), aadPayload(id)),
    fileEnc: systemEncrypt(file.toString('base64'), aadFile(id)),
    createdBy: user.id,
    organizationId,
    createdAt: now,
    updatedAt: now,
  });
  return getTemplate(id, scope);
}

export async function updateTemplate(id: string, scope: TemplateScope, patch: { name?: string; mapping?: TemplateMapping }): Promise<TemplateDetail> {
  const cur = toDetail(await findRow(id, scope));
  const next: Payload = { name: patch.name ?? cur.name, mapping: patch.mapping ?? cur.mapping };
  await db
    .update(orgTemplates)
    .set({ payloadEnc: systemEncrypt(JSON.stringify(next), aadPayload(id)), updatedAt: new Date() })
    .where(and(eq(orgTemplates.id, id), scope));
  return getTemplate(id, scope);
}

export async function deleteTemplate(id: string, scope: TemplateScope): Promise<void> {
  const n = affectedRows(await db.delete(orgTemplates).where(and(eq(orgTemplates.id, id), scope)));
  if (!n) throw Errors.notFound('Vorlage nicht gefunden.');
}
