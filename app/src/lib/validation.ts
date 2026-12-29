import { z } from '@/lib/zod';

/** Clientseitige Vorprüfung – maßgeblich ist die Validierung im Backend. */
export const usernameSchema = z.string().trim()
  .min(3, 'Mindestens 3 Zeichen.')
  .max(64, 'Höchstens 64 Zeichen.')
  .regex(/^[A-Za-z0-9._-]+$/, 'Erlaubt sind Buchstaben, Ziffern, Punkt, Binde- und Unterstrich.');

export const emailSchema = z.string().trim().max(254, 'E-Mail-Adresse ist zu lang.').email('Bitte gültige E-Mail-Adresse eingeben.');

export const newPasswordSchema = z.string().min(10, 'Mindestens 10 Zeichen.').max(256, 'Höchstens 256 Zeichen.');
