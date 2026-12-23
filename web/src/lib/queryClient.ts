import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

/** Retrying helps when the request never arrived or a proxy answered for a restarting server. */
function isTransient(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || [502, 503, 504].includes(error.status));
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        retry: (failureCount, error) => failureCount < 2 && isTransient(error),
        refetchOnWindowFocus: false,
        // navigator.onLine is wrong on some campus networks; let requests fail and say so instead of
        // pausing silently.
        networkMode: 'always',
      },
      mutations: {
        // Repeating a write is the user's decision.
        retry: false,
        networkMode: 'always',
      },
    },
  });
}

/**
 * Every query key in the app. Admin keys start with 'admin' because signing in and out drops that whole
 * branch. Invalidate a prefix to refresh everything under it: `queryKeys.tests.one(id)` covers the
 * detail, questions and results of one test.
 */
export const queryKeys = {
  appInfo: ['appInfo'] as const,

  admin: ['admin'] as const,
  session: ['admin', 'session'] as const,
  admins: ['admin', 'admins'] as const,
  tests: {
    /** The dashboard list and everything about every test. */
    all: ['admin', 'tests'] as const,
    list: ['admin', 'tests', 'list'] as const,
    one: (testId: number) => ['admin', 'tests', testId] as const,
    detail: (testId: number) => ['admin', 'tests', testId, 'detail'] as const,
    questions: (testId: number) => ['admin', 'tests', testId, 'questions'] as const,
    /** GET /results: test, one row per candidate, and stats. The Candidates tab reads it too. */
    results: (testId: number) => ['admin', 'tests', testId, 'results'] as const,
  },
  attempt: (attemptId: number) => ['admin', 'attempts', attemptId] as const,

  publicTest: (shareToken: string) => ['publicTest', shareToken] as const,
  candidateHome: (inviteToken: string) => ['candidateHome', inviteToken] as const,
};
