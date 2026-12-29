/** GET /api/features – Standard der Organisation und für den Benutzer wirksame Funktionen. */
import { Hono } from 'hono';
import type { AppEnv } from '../http/ctx';
import { userOf } from '../http/helpers';
import { getFeaturesFor } from '../services/features';

export const featuresRouter = new Hono<AppEnv>();

featuresRouter.get('/', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await getFeaturesFor(userOf(c).id));
});
