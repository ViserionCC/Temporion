/** Einheitlicher Anwendungsfehler – wird von der zentralen Fehlerbehandlung in ApiError-JSON übersetzt. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  validation: (message = 'Ungültige Eingabe.', details?: unknown) => new AppError(400, 'VALIDATION_ERROR', message, details),
  unauthorized: (message = 'Bitte melden Sie sich an.') => new AppError(401, 'UNAUTHORIZED', message),
  forbidden: (message = 'Keine Berechtigung.') => new AppError(403, 'FORBIDDEN', message),
  notFound: (message = 'Nicht gefunden.') => new AppError(404, 'NOT_FOUND', message),
  conflict: (message: string, details?: unknown) => new AppError(409, 'CONFLICT', message, details),
};
