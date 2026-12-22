/**
 * Typed client for the JSON API. The route map in shared/api.ts decides which params, body and response
 * each call has:
 *
 *   const { test } = await api('GET /api/admin/tests/:id', { params: { id } });
 *
 * Every failure is an ApiError, except a request cancelled through `signal`, which rejects with the
 * browser's AbortError as usual.
 */
import {
  DOWNLOAD_ROUTES,
  type ApiRoutes,
  type ErrorCode,
  type RouteKey,
  type RouteResponse,
  type UploadRoutes,
} from '../../../shared/api';
import type { ApiErrorBody } from '../../../shared/types';
import { viewerTimeZone } from './format';

/** Codes the client adds to the server's ERROR_CODES. */
export type ClientErrorCode =
  /** No response at all: offline, server down, connection dropped, timed out. `status` is 0. */
  | 'network_error'
  /** The response was not the JSON the API sends, e.g. an error page from a reverse proxy. */
  | 'unexpected_response';

export type ApiErrorCode = ErrorCode | ClientErrorCode;

export class ApiError extends Error {
  /** HTTP status, or 0 when no response arrived. */
  readonly status: number;
  /** One of ApiErrorCode; typed as a string too because an older page can meet a newer server. */
  readonly code: ApiErrorCode | (string & {});
  readonly details: unknown;
  /** From the Retry-After header (rate limiting), else null. */
  readonly retryAfterMs: number | null;

  constructor(init: {
    status: number;
    code: ApiErrorCode | (string & {});
    message: string;
    details?: unknown;
    retryAfterMs?: number | null;
    cause?: unknown;
  }) {
    super(init.message, { cause: init.cause });
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.retryAfterMs = init.retryAfterMs ?? null;
  }
}

/** Narrows an unknown error; with codes, also checks that it is one of them. */
export function isApiError(error: unknown, ...codes: ApiErrorCode[]): error is ApiError {
  return error instanceof ApiError && (codes.length === 0 || (codes as string[]).includes(error.code));
}

interface CommonOptions {
  /** Attempt token, sent as `Authorization: Bearer …` (the /api/attempt routes need it). */
  token?: string;
  signal?: AbortSignal;
  /** Lets the request outlive the page. Browsers cap the body of such requests at 64 KiB. */
  keepalive?: boolean;
}

type ParamsOption<R> = R extends { params: infer P } ? { params: P } : { params?: undefined };
type BodyOption<R> = R extends { body: infer B } ? { body: B } : { body?: undefined };

export type ApiOptions<K extends RouteKey> = CommonOptions &
  ParamsOption<ApiRoutes[K]> &
  BodyOption<ApiRoutes[K]>;

/** Options may be left out only for routes that have neither params nor a body. */
type ApiArgs<K extends RouteKey> = ApiRoutes[K] extends { params: unknown } | { body: unknown }
  ? [options: ApiOptions<K>]
  : [options?: ApiOptions<K>];

export function api<K extends RouteKey>(key: K, ...args: ApiArgs<K>): Promise<RouteResponse<K>> {
  const options: CommonOptions & { params?: object; body?: unknown } = args[0] ?? {};
  const { method, path } = splitKey(key, options.params);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return request<RouteResponse<K>>(path, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
    keepalive: options.keepalive,
  });
}

/** Sends one file as multipart/form-data. */
export function uploadFile<K extends keyof UploadRoutes>(
  key: K,
  params: UploadRoutes[K]['params'],
  file: File,
  options: { signal?: AbortSignal } = {},
): Promise<UploadRoutes[K]['response']> {
  const { method, path } = splitKey(key, params);
  const body = new FormData();
  body.append('file', file, file.name);
  // No Content-Type header: the browser adds it with the multipart boundary.
  return request(path, { method, headers: { Accept: 'application/json' }, body, signal: options.signal });
}

/** URLs for `<Button href={downloadUrls.report(testId)} download>`. */
export const downloadUrls = {
  ...DOWNLOAD_ROUTES,
  /** Timestamps in the workbook use the viewer's time zone unless another one is given. */
  report: (testId: number, tz: string = viewerTimeZone()) => DOWNLOAD_ROUTES.report(testId, tz),
} as const;

type UnauthenticatedListener = () => void;
const unauthenticatedListeners = new Set<UnauthenticatedListener>();

/**
 * Called whenever an admin request is answered with 401 `unauthenticated` (session expired, signed out
 * elsewhere, account deactivated). lib/session.ts uses it to send the user to the sign-in page.
 */
export function onUnauthenticated(listener: UnauthenticatedListener): () => void {
  unauthenticatedListeners.add(listener);
  return () => unauthenticatedListeners.delete(listener);
}

function splitKey(key: string, params: object | undefined): { method: string; path: string } {
  const space = key.indexOf(' ');
  const path = key.slice(space + 1).replace(/:(\w+)/g, (_match, name: string) => {
    const value = (params as Record<string, unknown> | undefined)?.[name];
    // An empty segment would silently address a different route.
    if (value == null || value === '') throw new Error(`Missing path parameter "${name}" for ${key}`);
    return encodeURIComponent(String(value));
  });
  return { method: key.slice(0, space), path };
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(path, { credentials: 'same-origin', ...init });
    text = await response.text();
  } catch (cause) {
    // A caller's own cancellation is not a failure to report. AbortSignal.timeout() is.
    if (init.signal?.aborted && (init.signal.reason as { name?: string })?.name !== 'TimeoutError')
      throw cause;
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: 'Could not reach the server. Check your internet connection and try again.',
      cause,
    });
  }

  const json = parseJson(text);
  if (response.ok) {
    if (json !== undefined) return json as T;
    throw new ApiError({
      status: response.status,
      code: 'unexpected_response',
      message: 'The server sent a response this page does not understand. Reload the page and try again.',
    });
  }

  const error = toApiError(response, json);
  if (error.code === 'unauthenticated' && path.startsWith('/api/admin/')) {
    for (const listener of unauthenticatedListeners) listener();
  }
  throw error;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toApiError(response: Response, json: unknown): ApiError {
  const retryAfter = Number(response.headers.get('Retry-After') ?? NaN);
  const common = {
    status: response.status,
    retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : null,
  };
  const body = (json as Partial<ApiErrorBody> | null | undefined)?.error;
  if (body && typeof body.code === 'string' && typeof body.message === 'string') {
    return new ApiError({ ...common, code: body.code, message: body.message, details: body.details });
  }
  return new ApiError({
    ...common,
    code: 'unexpected_response',
    message:
      response.status >= 500
        ? `The server is not available right now (HTTP ${response.status}). Try again in a minute.`
        : `The request failed (HTTP ${response.status}). Reload the page and try again.`,
  });
}
