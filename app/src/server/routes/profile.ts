/** /api/profile – eigenes Profil ändern (Benutzername nur lokal, E-Mail). */
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../http/ctx';
import { ctxOf, readJson, userOf } from '../http/helpers';
import { toPublicUser, updateProfile } from '../services/users';
import { audit } from '../services/audit';
import { emailSchema, usernameSchema } from '../validation';

export const profileRouter = new Hono<AppEnv>();

const profileSchema = z
  .object({
    username: usernameSchema.optional(),
    email: z.union([emailSchema, z.literal('')]).optional(),
  })
  .strict();

profileRouter.put('/', async (c) => {
  const input = profileSchema.parse(await readJson(c));
  const user = userOf(c);
  const row = await updateProfile(user.id, input);
  await audit(ctxOf(c), 'user.profile_updated', { type: 'user', id: user.id }, {
    usernameChanged: input.username !== undefined && input.username !== user.username,
    emailChanged: input.email !== undefined,
  });
  return c.json({ user: toPublicUser(row) });
});
