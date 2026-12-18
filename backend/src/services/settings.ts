/** Benutzereinstellungen – verschlüsselt in user_settings (AAD "user_settings:<userId>:settings"). */
import { mergeSettings, type UserSettings } from '@azb/shared';
import { db, tbl } from '../db/knex';
import { decryptForUser, encryptForUser } from '../crypto/index';

function aad(userId: number): string {
  return `user_settings:${userId}:settings`;
}

export async function getUserSettings(userId: number): Promise<UserSettings> {
  const row = (await db(tbl('user_settings')).where({ user_id: userId }).first()) as { payload_enc: string } | undefined;
  if (!row) return mergeSettings(null);
  const stored = await decryptForUser<Partial<UserSettings>>(userId, row.payload_enc, aad(userId));
  return mergeSettings(stored);
}

/** Übernimmt eine (bereits validierte) Teiländerung und speichert die vollständigen Einstellungen. */
export async function updateUserSettings(userId: number, patch: Partial<UserSettings>): Promise<UserSettings> {
  const current = await getUserSettings(userId);
  const next = mergeSettings({
    ...current,
    ...patch,
    weeklyTargetMinutes: { ...current.weeklyTargetMinutes, ...(patch.weeklyTargetMinutes ?? {}) },
    defaultIntervals: { ...current.defaultIntervals, ...(patch.defaultIntervals ?? {}) },
  });
  const payload = await encryptForUser(userId, next, aad(userId));
  const now = new Date();
  await db(tbl('user_settings'))
    .insert({ user_id: userId, payload_enc: payload, updated_at: now })
    .onConflict('user_id')
    .merge({ payload_enc: payload, updated_at: now });
  return next;
}
