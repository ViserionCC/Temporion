/**
 * Unternehmen (Organisationen). Verwaltung nur durch Systemadministratoren.
 * Benutzer ohne Unternehmen sehen nur die gemeinsamen Vorlagen.
 */
import { asc, count, eq } from 'drizzle-orm';
import type { Organization } from '@azb/shared';
import { affectedRows, db, isDuplicateError, isReferencedError, orgTemplates, organizations, users } from '../db';
import { Errors } from '../errors';

const NAME_TAKEN = 'Es gibt bereits ein Unternehmen mit diesem Namen.';

export async function listOrganizations(): Promise<Organization[]> {
  const [rows, userCounts, templateCounts] = await Promise.all([
    db.select().from(organizations).orderBy(asc(organizations.name)),
    db.select({ id: users.organizationId, c: count() }).from(users).groupBy(users.organizationId),
    db.select({ id: orgTemplates.organizationId, c: count() }).from(orgTemplates).groupBy(orgTemplates.organizationId),
  ]);
  const of = (list: Array<{ id: number | null; c: number }>, id: number) => Number(list.find((x) => x.id === id)?.c ?? 0);
  return rows.map((r) => ({ id: r.id, name: r.name, userCount: of(userCounts, r.id), templateCount: of(templateCounts, r.id) }));
}

export async function assertOrganization(id: number): Promise<void> {
  const [row] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, id)).limit(1);
  if (!row) throw Errors.validation('Dieses Unternehmen gibt es nicht.');
}

async function getOrganization(id: number): Promise<Organization> {
  const org = (await listOrganizations()).find((o) => o.id === id);
  if (!org) throw Errors.notFound('Unternehmen nicht gefunden.');
  return org;
}

export async function createOrganization(name: string): Promise<Organization> {
  try {
    const [res] = await db.insert(organizations).values({ name, createdAt: new Date() });
    return await getOrganization(Number(res.insertId));
  } catch (err) {
    if (isDuplicateError(err)) throw Errors.conflict(NAME_TAKEN);
    throw err;
  }
}

export async function renameOrganization(id: number, name: string): Promise<Organization> {
  try {
    await db.update(organizations).set({ name }).where(eq(organizations.id, id));
  } catch (err) {
    if (isDuplicateError(err)) throw Errors.conflict(NAME_TAKEN);
    throw err;
  }
  return getOrganization(id);
}

/** Löscht das Unternehmen samt seinen Vorlagen (CASCADE). Der Fremdschlüssel verhindert das, solange Benutzer zugeordnet sind. */
export async function deleteOrganization(id: number): Promise<void> {
  try {
    if (!affectedRows(await db.delete(organizations).where(eq(organizations.id, id)))) throw Errors.notFound('Unternehmen nicht gefunden.');
  } catch (err) {
    if (isReferencedError(err)) throw Errors.conflict('Dem Unternehmen sind noch Benutzer zugeordnet. Bitte ordnen Sie diese zuerst um.');
    throw err;
  }
}
