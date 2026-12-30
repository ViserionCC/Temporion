/**
 * Anfragekontext für Hono: Client-IP, angemeldeter Benutzer und Session.
 * Wird von der Middleware gesetzt (c.var.ctx) und an Services/Audit weitergereicht.
 */
import type { Context } from 'hono';
import type { AuthSource, Role } from '@azb/shared';
import { getConfig } from '../config';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  role: Role;
  authSource: AuthSource;
  organizationId: number | null;
}

export interface ReqCtx {
  ip: string | null;
  user?: AuthUser;
  /** sha256 der aktuellen Session (DB-Schlüssel) */
  sessionId?: string;
}

/** Von der Laufzeit (TanStack Start/Nitro bzw. Tests) übergebene Anfragedaten. */
export interface AppBindings {
  /** Adresse der TCP-Verbindung (nicht manipulierbar) */
  remoteIp?: string;
}

export type AppEnv = { Bindings: AppBindings; Variables: { ctx: ReqCtx } };
export type AppContext = Context<AppEnv>;

/**
 * Client-IP. Hinter einem vertrauenswürdigen Proxy (TRUST_PROXY=true, entspricht Express "trust proxy = 1")
 * zählt der ganz rechte X-Forwarded-For-Eintrag (vom Proxy gesetzt), nie der linke (fälschbar).
 */
export function resolveClientIp(headers: Headers, remoteIp?: string): string | null {
  let ip = remoteIp ?? null;
  if (getConfig().TRUST_PROXY) {
    const xff = headers.get('x-forwarded-for');
    const last = xff?.split(',').pop()?.trim();
    if (last) ip = last;
  }
  return ip ? ip.slice(0, 45) : null;
}

export const getCtx = (c: AppContext): ReqCtx => c.get('ctx');
