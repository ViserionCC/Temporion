/** /api/profile – eigenes Profil ändern (Benutzername nur lokal, E-Mail). */
import { Router } from 'express';
import { z } from 'zod';
import { toPublicUser, updateProfile } from '../services/users';
import { audit } from '../services/audit';
import { emailSchema, usernameSchema } from '../validation';

export const profileRouter = Router();

const profileSchema = z
  .object({
    username: usernameSchema.optional(),
    email: z.union([emailSchema, z.literal('')]).optional(),
  })
  .strict();

profileRouter.put('/', async (req, res) => {
  const input = profileSchema.parse(req.body);
  const row = await updateProfile(req.user!.id, input);
  await audit(req, 'user.profile_updated', { type: 'user', id: req.user!.id }, {
    usernameChanged: input.username !== undefined && input.username !== req.user!.username,
    emailChanged: input.email !== undefined,
  });
  res.json({ user: toPublicUser(row) });
});
