/** /api/dashboard – Kennzahlen des angemeldeten Benutzers. */
import { Router } from 'express';
import { buildDashboard, todayInTimeZone } from '@azb/shared';
import { listDayRecords } from '../services/days';
import { getUserSettings } from '../services/settings';

export const dashboardRouter = Router();

dashboardRouter.get('/', async (req, res) => {
  const userId = req.user!.id;
  const [records, settings] = await Promise.all([listDayRecords(userId), getUserSettings(userId)]);
  res.json(buildDashboard(records, settings, todayInTimeZone(settings.timezone)));
});
