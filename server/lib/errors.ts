import { ERROR_CODES, type ErrorCode } from '../../shared/api';

/** Throw from any handler or service; the error middleware turns it into `{ error: { code, message, details } }`. */
export class HttpError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = ERROR_CODES[code];
  }
}

export const notFound = (what = 'Resource') => new HttpError('not_found', `${what} not found`);
export const badRequest = (message: string, details?: unknown) =>
  new HttpError('bad_request', message, details);
export const conflict = (message: string, code: ErrorCode = 'conflict', details?: unknown) =>
  new HttpError(code, message, details);
export const forbidden = (message = 'You are not allowed to do this') => new HttpError('forbidden', message);
