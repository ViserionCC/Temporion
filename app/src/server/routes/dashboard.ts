/** /api/dashboard – Kennzahlen des angemeldeten Benutzers. */
import { Hono } from 'hono';
import { buildDashboard, todayInTimeZone } from '@azb/shared';
import type { AppEnv } from '../http/ctx';
import { userOf } from '../http/helpers';
import { listDayRecords } from '../services/days';
import { getUserSettings } from '../services/settings';

export const dashboardRouter = new Hono<AppEnv>();

dashboardRouter.get('/', async (c) => {
  const userId = userOf(c).id;
  const [records, settings] = await Promise.all([listDayRecords(userId), getUserSettings(userId)]);
  return c.json(buildDashboard(records, settings, todayInTimeZone(settings.timezone)));
});
