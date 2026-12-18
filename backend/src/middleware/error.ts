/** Zentrale Fehlerbehandlung: einheitliches JSON-Fehlerformat, keine internen Details an den Client. */
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../errors';
import { describeError, logger } from '../logger';

function send(res: Parameters<ErrorRequestHandler>[2], status: number, code: string, message: string, details?: unknown) {
  res.status(status).json({ error: details === undefined ? { code, message } : { code, message, details } });
}

export const apiNotFound: RequestHandler = (_req, res) => {
  send(res, 404, 'NOT_FOUND', 'Diese API-Route existiert nicht.');
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (res.headersSent) {
    logger.error({ err: describeError(err) }, 'Fehler nach Senden der Antwort');
    return;
  }
  if (err instanceof AppError) {
    if (err.status >= 500) logger.error({ err: describeError(err) }, 'Anwendungsfehler');
    return send(res, err.status, err.code, err.message, err.details);
  }
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = issues[0];
    const message = first ? (first.path ? `${first.path}: ${first.message}` : first.message) : 'Ungültige Eingabe.';
    return send(res, 400, 'VALIDATION_ERROR', message, { issues });
  }
  const e = err as { type?: string; status?: number; statusCode?: number; code?: string; name?: string };
  if (e?.type === 'entity.parse.failed') return send(res, 400, 'VALIDATION_ERROR', 'Ungültiges JSON im Anfragekörper.');
  if (e?.type === 'entity.too.large') return send(res, 413, 'VALIDATION_ERROR', 'Die Anfrage ist zu groß.');
  if (e?.name === 'MulterError') {
    const msg = e.code === 'LIMIT_FILE_SIZE' ? 'Die Datei ist zu groß (max. 5 MB).' : 'Ungültiger Datei-Upload.';
    return send(res, 400, 'VALIDATION_ERROR', msg);
  }
  const status = e?.status ?? e?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return send(res, status, status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR', 'Ungültige Anfrage.');
  }
  logger.error({ err: describeError(err), method: req.method, path: req.path }, 'Unerwarteter Fehler');
  send(res, 500, 'INTERNAL', 'Interner Serverfehler. Bitte später erneut versuchen.');
};
