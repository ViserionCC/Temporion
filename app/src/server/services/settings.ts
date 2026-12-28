/** Benutzereinstellungen – verschlüsselt in user_settings (AAD "user_settings:<userId>:settings"). */
import { mergeSettings, type UserSettings } from '@azb/shared';
import { eq } from 'drizzle-orm';
import { db, userSettings } from '../db';
import { decryptForUser, encryptForUser } from '../crypto/index';

function aad(userId: number): string {
  return `user_settings:${userId}:settings`;
}

export async function getUserSettings(userId: number): Promise<UserSettings> {
  const [row] = await db.select({ payloadEnc: userSettings.payloadEnc }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  if (!row) return mergeSettings(null);
  const stored = await decryptForUser<Partial<UserSettings>>(userId, row.payloadEnc, aad(userId));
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
  await db
    .insert(userSettings)
    .values({ userId, payloadEnc: payload, updatedAt: now })
    .onDuplicateKeyUpdate({ set: { payloadEnc: payload, updatedAt: now } });
  return next;
}
