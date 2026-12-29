/**
 * Excel-Vorlagen der Organisation. Verwaltung nur durch Administratoren; alle Benutzer dürfen
 * fertig zugeordnete Vorlagen für ihren Export auswählen, aber nicht ändern.
 * Datei und Zuordnung sind mit dem Systemschlüssel verschlüsselt (AAD enthält Tabelle, ID und Feld).
 */
import { randomUUID } from 'node:crypto';
import { asc, count, eq } from 'drizzle-orm';
import { affectedRows, db, orgTemplates } from '../db';
import { systemDecrypt, systemEncrypt } from '../crypto';
import { Errors } from '../errors';
import type { TemplateMapping } from '../excel/bridge';

export const MAX_TEMPLATES = 20;
export const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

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
}
export interface TemplateDetail extends TemplateSummary {
  mapping: TemplateMapping | null;
}

function toDetail(r: Row): TemplateDetail {
  const p = JSON.parse(systemDecrypt(r.payloadEnc, aadPayload(r.id))) as Payload;
  return { id: r.id, name: p.name, hasMapping: p.mapping !== null, mapping: p.mapping, updatedAt: new Date(r.updatedAt).toISOString() };
}

/** Alle Vorlagen (Administration). Mit `onlyReady` nur solche mit gespeicherter Zuordnung (Auswahl im Export). */
export async function listTemplates(onlyReady = false): Promise<TemplateSummary[]> {
  const rows = await db.select().from(orgTemplates).orderBy(asc(orgTemplates.createdAt));
  const out: TemplateSummary[] = [];
  for (const r of rows) {
    const { mapping: _m, ...s } = toDetail(r);
    if (!onlyReady || s.hasMapping) out.push(s);
  }
  return out;
}

async function findRow(id: string): Promise<Row> {
  const [row] = await db.select().from(orgTemplates).where(eq(orgTemplates.id, id)).limit(1);
  if (!row) throw Errors.notFound('Vorlage nicht gefunden.');
  return row;
}

export async function getTemplate(id: string): Promise<TemplateDetail> {
  return toDetail(await findRow(id));
}

export async function getTemplateFile(id: string): Promise<Buffer> {
  const [row] = await db.select({ fileEnc: orgTemplates.fileEnc }).from(orgTemplates).where(eq(orgTemplates.id, id)).limit(1);
  if (!row) throw Errors.notFound('Vorlage nicht gefunden.');
  return Buffer.from(systemDecrypt(row.fileEnc, aadFile(id)), 'base64');
}

export async function createTemplate(createdBy: number, name: string, file: Buffer): Promise<TemplateDetail> {
  const [total] = await db.select({ c: count() }).from(orgTemplates);
  if (Number(total?.c ?? 0) >= MAX_TEMPLATES) {
    throw Errors.validation(`Es sind höchstens ${MAX_TEMPLATES} Vorlagen möglich.`);
  }
  const id = randomUUID();
  const now = new Date();
  await db.insert(orgTemplates).values({
    id,
    payloadEnc: systemEncrypt(JSON.stringify({ name, mapping: null } satisfies Payload), aadPayload(id)),
    fileEnc: systemEncrypt(file.toString('base64'), aadFile(id)),
    createdBy,
    createdAt: now,
    updatedAt: now,
  });
  return getTemplate(id);
}

export async function updateTemplate(id: string, patch: { name?: string; mapping?: TemplateMapping }): Promise<TemplateDetail> {
  const cur = toDetail(await findRow(id));
  const next: Payload = { name: patch.name ?? cur.name, mapping: patch.mapping ?? cur.mapping };
  await db
    .update(orgTemplates)
    .set({ payloadEnc: systemEncrypt(JSON.stringify(next), aadPayload(id)), updatedAt: new Date() })
    .where(eq(orgTemplates.id, id));
  return getTemplate(id);
}

export async function deleteTemplate(id: string): Promise<void> {
  const n = affectedRows(await db.delete(orgTemplates).where(eq(orgTemplates.id, id)));
  if (!n) throw Errors.notFound('Vorlage nicht gefunden.');
}
