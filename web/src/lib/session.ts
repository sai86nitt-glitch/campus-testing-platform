import { createContext, useContext } from 'react';
import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query';
import { api, isApiError, onUnauthenticated } from './api';
import { queryKeys } from './queryClient';
import type { RouteResponse } from '../../../shared/api';

export type AdminSession = RouteResponse<'GET /api/admin/auth/me'>;

/** Resolves to null when nobody is signed in, so "signed out" is a state and not an error. */
export const adminSessionQuery = queryOptions({
  queryKey: queryKeys.session,
  queryFn: async ({ signal }): Promise<AdminSession | null> => {
    try {
      return await api('GET /api/admin/auth/me', { signal });
    } catch (error) {
      if (isApiError(error, 'unauthenticated')) return null;
      throw error;
    }
  },
  staleTime: 5 * 60_000,
});

/** The session query itself: `data` is undefined while loading and null when signed out. */
export function useAdminSession() {
  return useQuery(adminSessionQuery);
}

/** Provided by AdminLayout. A context, so pages never see the moment the session query turns null. */
export const AdminSessionContext = createContext<AdminSession | null>(null);

/** The signed-in admin and app name. Only for components rendered inside AdminLayout. */
export function useCurrentAdmin(): AdminSession {
  const session = useContext(AdminSessionContext);
  if (!session) throw new Error('useCurrentAdmin() needs a signed-in admin: render it inside AdminLayout');
  return session;
}

/** Any admin request answered with 401 marks the session as gone; AdminLayout then redirects to sign-in. */
export function watchSession(queryClient: QueryClient): () => void {
  return onUnauthenticated(() => queryClient.setQueryData(queryKeys.session, null));
}

export function loginPath(next: string): string {
  return next === '/admin' ? '/admin/login' : `/admin/login?next=${encodeURIComponent(next)}`;
}

/** Where to go after sign-in. Anything that is not a page of the console is ignored (open redirects). */
export function safeNextPath(next: string | null): string {
  const fallback = '/admin';
  if (!next?.startsWith('/')) return fallback;
  let url: URL;
  try {
    url = new URL(next, window.location.origin);
  } catch {
    return fallback;
  }
  const isConsole = url.pathname === '/admin' || url.pathname.startsWith('/admin/');
  if (url.origin !== window.location.origin || !isConsole || url.pathname === '/admin/login') return fallback;
  return url.pathname + url.search + url.hash;
}
