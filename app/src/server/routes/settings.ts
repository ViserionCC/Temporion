/** /api/settings – persönliche Einstellungen (verschlüsselt gespeichert). */
import { Hono } from 'hono';
import type { UserSettings } from '@azb/shared';
import type { AppEnv } from '../http/ctx';
import { readJson, userOf } from '../http/helpers';
import { getUserSettings, updateUserSettings } from '../services/settings';
import { settingsPatchSchema } from '../validation';

export const settingsRouter = new Hono<AppEnv>();

settingsRouter.get('/', async (c) => c.json(await getUserSettings(userOf(c).id)));

settingsRouter.put('/', async (c) => {
  const patch = settingsPatchSchema.parse(await readJson(c)) as Partial<UserSettings>;
  return c.json(await updateUserSettings(userOf(c).id, patch));
});
