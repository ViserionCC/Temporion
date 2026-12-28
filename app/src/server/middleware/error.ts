/** Zentrale Fehlerbehandlung: einheitliches JSON-Fehlerformat, keine internen Details an den Client. */
import type { ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';
import { AppError } from '../errors';
import type { AppEnv } from '../http/ctx';
import { describeError, logger } from '../logger';

function body(code: string, message: string, details?: unknown) {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

export const apiNotFound: NotFoundHandler<AppEnv> = (c) => c.json(body('NOT_FOUND', 'Diese API-Route existiert nicht.'), 404);

export const errorHandler: ErrorHandler<AppEnv> = (err, c) => {
  if (err instanceof AppError) {
    if (err.status >= 500) logger.error({ err: describeError(err) }, 'Anwendungsfehler');
    return c.json(body(err.code, err.message, err.details), err.status as 400);
  }
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = issues[0];
    const message = first ? (first.path ? `${first.path}: ${first.message}` : first.message) : 'Ungültige Eingabe.';
    return c.json(body('VALIDATION_ERROR', message, { issues }), 400);
  }
  if (err instanceof HTTPException) {
    const status = err.status;
    if (status >= 400 && status < 500) return c.json(body(status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR', 'Ungültige Anfrage.'), status as 400);
  }
  // Fehler mit status 413 (zu große Anfrage, siehe readJson) – ohne interne Details
  const st = (err as { status?: number }).status;
  if (st === 413) return c.json(body('VALIDATION_ERROR', 'Die Anfrage ist zu groß.'), 413);
  logger.error({ err: describeError(err), method: c.req.method, path: c.req.path }, 'Unerwarteter Fehler');
  return c.json(body('INTERNAL', 'Interner Serverfehler. Bitte später erneut versuchen.'), 500);
};
