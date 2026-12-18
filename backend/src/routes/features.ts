/** GET /api/features – Standard der Organisation und für den Benutzer wirksame Funktionen. */
import { Router } from 'express';
import { getFeaturesFor } from '../services/features';

export const featuresRouter = Router();

featuresRouter.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await getFeaturesFor(req.user!.id));
});
