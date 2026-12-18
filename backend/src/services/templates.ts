/**
 * Excel-Vorlagen der Organisation. Verwaltung nur durch Administratoren; alle Benutzer dürfen
 * fertig zugeordnete Vorlagen für ihren Export auswählen, aber nicht ändern.
 * Datei und Zuordnung sind mit dem Systemschlüssel verschlüsselt (AAD enthält Tabelle, ID und Feld).
 */
import { randomUUID } from 'node:crypto';
import { db, tbl } from '../db/knex';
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
interface Row {
  id: string;
  payload_enc: string;
  created_at: Date;
  updated_at: Date;
}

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
  const p = JSON.parse(systemDecrypt(r.payload_enc, aadPayload(r.id))) as Payload;
  return { id: r.id, name: p.name, hasMapping: p.mapping !== null, mapping: p.mapping, updatedAt: new Date(r.updated_at).toISOString() };
}

/** Alle Vorlagen (Administration). Mit `onlyReady` nur solche mit gespeicherter Zuordnung (Auswahl im Export). */
export async function listTemplates(onlyReady = false): Promise<TemplateSummary[]> {
  const rows = (await db(tbl('org_templates')).orderBy('created_at')) as Row[];
  const out: TemplateSummary[] = [];
  for (const r of rows) {
    const { mapping: _m, ...s } = toDetail(r);
    if (!onlyReady || s.hasMapping) out.push(s);
  }
  return out;
}

async function findRow(id: string): Promise<Row> {
  const row = (await db(tbl('org_templates')).where({ id }).first()) as Row | undefined;
  if (!row) throw Errors.notFound('Vorlage nicht gefunden.');
  return row;
}

export async function getTemplate(id: string): Promise<TemplateDetail> {
  return toDetail(await findRow(id));
}

export async function getTemplateFile(id: string): Promise<Buffer> {
  const row = (await db(tbl('org_templates')).where({ id }).first('id', 'file_enc')) as { id: string; file_enc: string } | undefined;
  if (!row) throw Errors.notFound('Vorlage nicht gefunden.');
  return Buffer.from(systemDecrypt(row.file_enc, aadFile(id)), 'base64');
}

export async function createTemplate(createdBy: number, name: string, file: Buffer): Promise<TemplateDetail> {
  const count = await db(tbl('org_templates')).count<{ c: number | string }[]>({ c: '*' });
  if (Number(count[0]?.c ?? 0) >= MAX_TEMPLATES) {
    throw Errors.validation(`Es sind höchstens ${MAX_TEMPLATES} Vorlagen möglich.`);
  }
  const id = randomUUID();
  const now = new Date();
  await db(tbl('org_templates')).insert({
    id,
    payload_enc: systemEncrypt(JSON.stringify({ name, mapping: null } satisfies Payload), aadPayload(id)),
    file_enc: systemEncrypt(file.toString('base64'), aadFile(id)),
    created_by: createdBy,
    created_at: now,
    updated_at: now,
  });
  return getTemplate(id);
}

export async function updateTemplate(id: string, patch: { name?: string; mapping?: TemplateMapping }): Promise<TemplateDetail> {
  const cur = toDetail(await findRow(id));
  const next: Payload = { name: patch.name ?? cur.name, mapping: patch.mapping ?? cur.mapping };
  await db(tbl('org_templates')).where({ id }).update({
    payload_enc: systemEncrypt(JSON.stringify(next), aadPayload(id)),
    updated_at: new Date(),
  });
  return getTemplate(id);
}

export async function deleteTemplate(id: string): Promise<void> {
  const n = await db(tbl('org_templates')).where({ id }).delete();
  if (!n) throw Errors.notFound('Vorlage nicht gefunden.');
}
