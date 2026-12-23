import { vi } from 'vitest';
import {
  ERROR_CODES,
  type ApiRoutes,
  type ErrorCode,
  type RouteKey,
  type UploadRoutes,
} from '../../../shared/api';
import type { AdminUser } from '../../../shared/types';
import type { AdminSession } from '../lib/session';

type Key = RouteKey | keyof UploadRoutes;
type ResponseOf<K extends Key> = K extends RouteKey
  ? ApiRoutes[K]['response']
  : K extends keyof UploadRoutes
    ? UploadRoutes[K]['response']
    : never;

export interface MockCall {
  key: string;
  /** Path parameters, decoded. */
  params: Record<string, string>;
  /** Parsed JSON, the FormData of an upload, or undefined. */
  body: unknown;
  headers: Headers;
}

/** A failure to answer with; see apiFailure(). */
class MockFailure {
  constructor(
    readonly code: ErrorCode,
    readonly message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {}
}

type Reply<K extends Key> = ResponseOf<K> | MockFailure;
type Handlers = { [K in Key]?: Reply<K> | ((call: MockCall) => Reply<K> | Promise<Reply<K>>) };

/** The error the server would send, with the status that belongs to the code. */
export function apiFailure(
  code: ErrorCode,
  message = 'Failed',
  details?: unknown,
  headers?: Record<string, string>,
): MockFailure {
  return new MockFailure(code, message, details, headers);
}

/**
 * Replaces fetch() with typed answers per route. Values are fixed answers, functions compute one:
 *
 *   const server = mockApi({
 *     'GET /api/admin/tests/:id': { test },
 *     'PATCH /api/admin/tests/:id': ({ body }) => ({ test: { ...test, ...(body as TestPatch) } }),
 *   });
 *   server.set('GET /api/admin/tests/:id', apiFailure('not_found', 'Test not found'));
 *   expect(server.calls('PATCH /api/admin/tests/:id')[0]!.body).toEqual({ title: 'New' });
 *
 * A request without a handler fails like a dropped connection and is printed, so the missing one is easy to
 * find. Undone after each test by test/setup.ts.
 */
export function mockApi(initial: Handlers = {}) {
  const handlers: Handlers = { ...initial };
  const log: MockCall[] = [];

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input), window.location.origin);
    const method = init.method ?? 'GET';
    for (const key of Object.keys(handlers) as Key[]) {
      const params = match(key, method, url.pathname);
      if (!params) continue;
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : (init.body ?? undefined);
      const call: MockCall = { key, params, body, headers: new Headers(init.headers) };
      log.push(call);
      const handler = handlers[key] as unknown;
      const reply: unknown = typeof handler === 'function' ? await handler(call) : handler;
      if (reply instanceof MockFailure) {
        const { code, message, details, headers } = reply;
        return Response.json({ error: { code, message, details } }, { status: ERROR_CODES[code], headers });
      }
      return Response.json(reply);
    }
    console.error(`mockApi: no handler for ${method} ${url.pathname}`);
    throw new TypeError('Failed to fetch');
  });
  vi.stubGlobal('fetch', fetchMock);

  return {
    /** Adds or replaces one handler. */
    set<K extends Key>(key: K, handler: NonNullable<Handlers[K]>) {
      handlers[key] = handler as Handlers[K];
    },
    calls: (key?: Key) => (key ? log.filter((call) => call.key === key) : log),
  };
}

function match(key: string, method: string, pathname: string): Record<string, string> | null {
  const [keyMethod, pattern] = key.split(' ') as [string, string];
  if (keyMethod !== method) return null;
  const want = pattern.split('/');
  const have = pathname.split('/');
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (const [i, part] of want.entries()) {
    if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(have[i]!);
    else if (part !== have[i]) return null;
  }
  return params;
}

export const TEST_ADMIN: AdminUser = {
  id: 1,
  email: 'olivia@example.com',
  name: 'Olivia Owner',
  role: 'owner',
  isActive: true,
  createdAt: Date.UTC(2026, 0, 5),
  lastLoginAt: Date.UTC(2026, 0, 6),
};

export const TEST_SESSION: AdminSession = { admin: TEST_ADMIN, appName: 'Test Console' };
