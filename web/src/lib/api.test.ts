import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RegisterRequest, SyncRequest } from '../../../shared/types';
import { api, ApiError, downloadUrls, isApiError, onUnauthenticated, uploadFile } from './api';

function stubFetch(respond: () => Response | Promise<Response>) {
  const fetchMock = vi.fn((_url: string, _init: RequestInit) => Promise.resolve().then(respond));
  vi.stubGlobal('fetch', fetchMock);
  return {
    get url() {
      return fetchMock.mock.calls[0]![0];
    },
    get init() {
      return fetchMock.mock.calls[0]![1];
    },
    header: (name: string) => new Headers(fetchMock.mock.calls[0]![1].headers).get(name),
    fetchMock,
  };
}

const failure =
  (status: number, code: string, message = 'Nope', details?: unknown) =>
  () =>
    Response.json({ error: { code, message, details } }, { status });

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('api()', () => {
  it('substitutes path parameters and returns the parsed body', async () => {
    const request = stubFetch(() => Response.json({ test: { id: 7 } }));
    const result = await api('GET /api/admin/tests/:id', { params: { id: 7 } });
    expect(request.url).toBe('/api/admin/tests/7');
    expect(request.init.method).toBe('GET');
    expect(request.init.body).toBeUndefined();
    expect(request.header('Content-Type')).toBeNull();
    expect(request.init.credentials).toBe('same-origin');
    expect(result).toEqual({ test: { id: 7 } });
  });

  it('encodes path parameters and keeps the rest of the path', async () => {
    const request = stubFetch(() => Response.json({ inviteToken: 'x' }));
    const body: RegisterRequest = { name: 'Asha', email: 'asha@example.com' };
    await api('POST /api/public/tests/:shareToken/register', { params: { shareToken: 'a/b ?c' }, body });
    expect(request.url).toBe('/api/public/tests/a%2Fb%20%3Fc/register');
  });

  it('refuses an empty path parameter instead of calling another route', () => {
    const request = stubFetch(() => Response.json({}));
    expect(() => api('GET /api/candidate/:inviteToken', { params: { inviteToken: '' } })).toThrow(
      /inviteToken/,
    );
    expect(request.fetchMock).not.toHaveBeenCalled();
  });

  it('sends JSON, the bearer token and keepalive', async () => {
    const request = stubFetch(() => Response.json({}));
    const body: SyncRequest = { clientNow: 5, currentQuestionId: null };
    await api('POST /api/attempt/sync', { token: 'secret', body, keepalive: true });
    expect(request.init.method).toBe('POST');
    expect(request.header('Content-Type')).toBe('application/json');
    expect(request.header('Authorization')).toBe('Bearer secret');
    expect(request.init.keepalive).toBe(true);
    expect(JSON.parse(request.init.body as string)).toEqual({ clientNow: 5, currentQuestionId: null });
  });

  it('type-checks options per route', () => {
    // Never called: these lines exist for the type checker (npx tsc -p web).
    const typeOnly = () => {
      void api('GET /api/admin/tests');
      void api('POST /api/admin/auth/logout');
      // @ts-expect-error params are required
      void api('GET /api/admin/tests/:id');
      // @ts-expect-error wrong parameter type
      void api('GET /api/admin/tests/:id', { params: { id: 'x' } });
      // @ts-expect-error body is required
      void api('POST /api/admin/auth/login', {});
      // @ts-expect-error this route takes no body
      void api('GET /api/admin/tests', { body: {} });
      // @ts-expect-error not a route
      void api('GET /api/nope');
    };
    expect(typeOnly).toBeTypeOf('function');
  });

  it('maps an API error body to ApiError', async () => {
    const issues = [{ path: 'email', message: 'Enter a valid email address' }];
    stubFetch(failure(400, 'validation_error', 'email: Enter a valid email address', { issues }));
    const error = await caught(api('GET /api/admin/tests'));
    expect(error).toMatchObject({
      status: 400,
      code: 'validation_error',
      message: 'email: Enter a valid email address',
      details: { issues },
      retryAfterMs: null,
    });
    expect(isApiError(error, 'validation_error')).toBe(true);
    expect(isApiError(error, 'not_found', 'conflict')).toBe(false);
  });

  it('reads Retry-After', async () => {
    stubFetch(() =>
      Response.json(
        { error: { code: 'rate_limited', message: 'Slow' } },
        { status: 429, headers: { 'Retry-After': '30' } },
      ),
    );
    expect((await caught(api('GET /api/admin/tests'))).retryAfterMs).toBe(30_000);
  });

  it('replaces a non-JSON error page with a readable message', async () => {
    stubFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await caught(api('GET /api/admin/tests'));
    expect(error).toMatchObject({ status: 502, code: 'unexpected_response' });
    expect(error.message).toContain('502');
    expect(error.message).not.toContain('<html>');
  });

  it('rejects a successful response that is not JSON', async () => {
    stubFetch(() => new Response('<!doctype html>', { status: 200 }));
    expect(await caught(api('GET /api/admin/tests'))).toMatchObject({
      status: 200,
      code: 'unexpected_response',
    });
  });

  it('turns a failed connection into network_error with status 0', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await caught(api('GET /api/admin/tests'))).toMatchObject({ status: 0, code: 'network_error' });
  });

  it('passes cancellation through but reports a timeout as network_error', async () => {
    const abort = new AbortController();
    abort.abort();
    stubFetch(() => Promise.reject(abort.signal.reason));
    await expect(api('GET /api/admin/tests', { signal: abort.signal })).rejects.toHaveProperty(
      'name',
      'AbortError',
    );

    const timeout = new AbortController();
    timeout.abort(new DOMException('timed out', 'TimeoutError'));
    stubFetch(() => Promise.reject(timeout.signal.reason));
    expect(await caught(api('GET /api/admin/tests', { signal: timeout.signal }))).toMatchObject({
      code: 'network_error',
    });
  });
});

describe('onUnauthenticated()', () => {
  const listener = vi.fn();
  const stop = onUnauthenticated(listener);
  afterEach(() => listener.mockClear());

  it('fires for admin routes whose session is gone, and only for those', async () => {
    stubFetch(failure(401, 'unauthenticated'));
    await caught(api('GET /api/admin/tests'));
    expect(listener).toHaveBeenCalledTimes(1);

    stubFetch(failure(401, 'invalid_credentials'));
    await caught(api('POST /api/admin/auth/login', { body: { email: 'a', password: 'b' } }));
    stubFetch(failure(401, 'unauthenticated'));
    await caught(api('GET /api/attempt', { token: 'x' }));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('stops after unsubscribing', async () => {
    stop();
    stubFetch(failure(401, 'unauthenticated'));
    await caught(api('GET /api/admin/tests'));
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('uploadFile()', () => {
  it('sends the file as multipart field "file" and leaves the content type to the browser', async () => {
    const request = stubFetch(() => Response.json({ fileName: 'q.xlsx' }));
    const file = new File(['data'], 'q.xlsx');
    await uploadFile('POST /api/admin/tests/:id/questions/import/preview', { id: 3 }, file);
    expect(request.url).toBe('/api/admin/tests/3/questions/import/preview');
    expect(request.header('Content-Type')).toBeNull();
    const sent = (request.init.body as FormData).get('file') as File;
    expect(sent.name).toBe('q.xlsx');
  });
});

describe('downloadUrls', () => {
  it('adds the viewer’s time zone to the report', () => {
    const zone = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(downloadUrls.report(4)).toBe(`/api/admin/tests/4/report.xlsx?tz=${zone}`);
    expect(downloadUrls.report(4, 'Asia/Kolkata')).toBe('/api/admin/tests/4/report.xlsx?tz=Asia%2FKolkata');
  });
});
