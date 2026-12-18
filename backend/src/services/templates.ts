/** Eigene Excel-Vorlagen: Speicherung verschlüsselt pro Benutzer, Zugriff nur über user_id. */
import { randomUUID } from 'node:crypto';
import { db, tbl } from '../db/knex';
import { decryptForUser, encryptForUser } from '../crypto';
import { Errors } from '../errors';
import type { TemplateMapping } from '../excel/bridge';

export const MAX_TEMPLATES_PER_USER = 10;
export const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

const aadPayload = (userId: number, id: string) => `export_templates:${userId}:${id}:payload`;
const aadFile = (userId: number, id: string) => `export_templates:${userId}:${id}:file`;

interface Payload {
  name: string;
  mapping: TemplateMapping | null;
}
interface Row {
  id: string;
  user_id: number;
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

async function toDetail(userId: number, r: Row): Promise<TemplateDetail> {
  const p = await decryptForUser<Payload>(userId, r.payload_enc, aadPayload(userId, r.id));
  return { id: r.id, name: p.name, hasMapping: p.mapping !== null, mapping: p.mapping, updatedAt: new Date(r.updated_at).toISOString() };
}

export async function listTemplates(userId: number): Promise<TemplateSummary[]> {
  const rows = (await db(tbl('export_templates')).where({ user_id: userId }).orderBy('created_at')) as Row[];
  const out: TemplateSummary[] = [];
  for (const r of rows) {
    const { mapping: _m, ...s } = await toDetail(userId, r);
    out.push(s);
  }
  return out;
}

async function findRow(userId: number, id: string): Promise<Row> {
  const row = (await db(tbl('export_templates')).where({ id, user_id: userId }).first()) as Row | undefined;
  if (!row) throw Errors.notFound('Vorlage nicht gefunden.');
  return row;
}

export async function getTemplate(userId: number, id: string): Promise<TemplateDetail> {
  return toDetail(userId, await findRow(userId, id));
}

export async function getTemplateFile(userId: number, id: string): Promise<Buffer> {
  const row = (await db(tbl('export_templates')).where({ id, user_id: userId }).first('id', 'file_enc')) as { id: string; file_enc: string } | undefined;
  if (!row) throw Errors.notFound('Vorlage nicht gefunden.');
  return Buffer.from(await decryptForUser<string>(userId, row.file_enc, aadFile(userId, id)), 'base64');
}

export async function createTemplate(userId: number, name: string, file: Buffer): Promise<TemplateDetail> {
  const count = await db(tbl('export_templates')).where({ user_id: userId }).count<{ c: number | string }[]>({ c: '*' });
  if (Number(count[0]?.c ?? 0) >= MAX_TEMPLATES_PER_USER) {
    throw Errors.validation(`Es sind höchstens ${MAX_TEMPLATES_PER_USER} eigene Vorlagen möglich.`);
  }
  const id = randomUUID();
  const now = new Date();
  await db(tbl('export_templates')).insert({
    id,
    user_id: userId,
    payload_enc: await encryptForUser(userId, { name, mapping: null } satisfies Payload, aadPayload(userId, id)),
    file_enc: await encryptForUser(userId, file.toString('base64'), aadFile(userId, id)),
    created_at: now,
    updated_at: now,
  });
  return getTemplate(userId, id);
}

export async function updateTemplate(
  userId: number,
  id: string,
  patch: { name?: string; mapping?: TemplateMapping },
): Promise<TemplateDetail> {
  const cur = await toDetail(userId, await findRow(userId, id));
  const next: Payload = { name: patch.name ?? cur.name, mapping: patch.mapping ?? cur.mapping };
  await db(tbl('export_templates')).where({ id, user_id: userId }).update({
    payload_enc: await encryptForUser(userId, next, aadPayload(userId, id)),
    updated_at: new Date(),
  });
  return getTemplate(userId, id);
}

export async function deleteTemplate(userId: number, id: string): Promise<void> {
  const n = await db(tbl('export_templates')).where({ id, user_id: userId }).delete();
  if (!n) throw Errors.notFound('Vorlage nicht gefunden.');
}
