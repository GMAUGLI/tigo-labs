import { IkeaError } from '../ikea/client';

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const badRequest = (message: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', message, details);
export const forbidden = (message = 'You do not have access to this action') => new AppError(403, 'FORBIDDEN', message);
export const unauthorized = (message = 'Please sign in') => new AppError(401, 'UNAUTHORIZED', message);
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);

/** Maps IKEA adapter failures to API errors the UI can explain to the operator. */
export function fromIkeaError(err: IkeaError): AppError {
  switch (err.code) {
    case 'LIST_NOT_FOUND':
      return new AppError(422, 'IKEA_LIST_NOT_FOUND', err.message);
    case 'BAD_REQUEST':
      return new AppError(502, 'IKEA_REJECTED', err.message);
    case 'UPSTREAM_CONTRACT':
      return new AppError(502, 'IKEA_CONTRACT_CHANGED', 'IKEA changed its data format. The parser needs an update.', {
        detail: err.message,
      });
    case 'TIMEOUT':
    case 'UPSTREAM_UNAVAILABLE':
      return new AppError(503, 'IKEA_UNAVAILABLE', 'IKEA is not responding right now. Try again in a minute.', {
        detail: err.message,
      });
  }
}

export function toAppError(err: unknown): AppError | null {
  if (err instanceof AppError) return err;
  if (err instanceof IkeaError) return fromIkeaError(err);
  return null;
}
