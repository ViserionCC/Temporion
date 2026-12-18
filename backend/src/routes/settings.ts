/** /api/settings – persönliche Einstellungen (verschlüsselt gespeichert). */
import { Router } from 'express';
import type { UserSettings } from '@azb/shared';
import { getUserSettings, updateUserSettings } from '../services/settings';
import { settingsPatchSchema } from '../validation';

export const settingsRouter = Router();

settingsRouter.get('/', async (req, res) => {
  res.json(await getUserSettings(req.user!.id));
});

settingsRouter.put('/', async (req, res) => {
  const patch = settingsPatchSchema.parse(req.body) as Partial<UserSettings>;
  res.json(await updateUserSettings(req.user!.id, patch));
});
