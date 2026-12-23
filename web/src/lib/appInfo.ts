import { useQuery } from '@tanstack/react-query';
import { DEFAULT_APP_NAME } from '../../../shared/constants';
import { api } from './api';
import { queryKeys } from './queryClient';

/** The configured app name for pages without an admin session. Empty while loading, to avoid a flash of the default. */
export function useAppName(): string {
  const query = useQuery({
    queryKey: queryKeys.appInfo,
    queryFn: ({ signal }) => api('GET /api/public/app', { signal }),
    staleTime: Infinity,
  });
  return query.data?.appName ?? (query.isPending ? '' : DEFAULT_APP_NAME);
}
