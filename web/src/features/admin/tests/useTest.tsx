import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import type { TestDetail } from '../../../../../shared/types';
import { Button, ErrorState, LoadingArea } from '../../../components/ui';
import { api, isApiError } from '../../../lib/api';
import { queryKeys } from '../../../lib/queryClient';
import { useDocumentTitle } from '../../../lib/useDocumentTitle';

/** How often the counts of a test that candidates can be taking are refreshed. */
export const LIVE_REFRESH_MS = 30_000;

/** The test id in the address, or null when it is not one ("/admin/tests/abc"). */
export function useTestId(): number | null {
  const id = Number(useParams().testId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function useTestDetail(testId: number | null) {
  return useQuery({
    queryKey: queryKeys.tests.detail(testId ?? 0),
    queryFn: ({ signal }) => api('GET /api/admin/tests/:id', { params: { id: testId! }, signal }),
    enabled: testId !== null,
    select: (data) => data.test,
    refetchInterval: (query) =>
      query.state.data?.test.status === 'published' || query.state.data?.test.inProgressCount
        ? LIVE_REFRESH_MS
        : false,
  });
}

/**
 * Loads the test of the current address and renders `children` with it; until then a loading, error or
 * not-found state. The workspace and each of its tabs use it, so the tabs also work on their own.
 */
export function TestGate({ children }: { children: (test: TestDetail) => ReactNode }) {
  const testId = useTestId();
  const query = useTestDetail(testId);

  // Before the data check: a test deleted by a colleague is still in the cache of this browser.
  if (testId === null || isApiError(query.error, 'not_found')) return <TestNotFound />;
  if (query.data) return children(query.data);
  if (query.isError) {
    return <ErrorState title="Could not load the test" error={query.error} onRetry={() => query.refetch()} />;
  }
  return <LoadingArea label="Loading the test" />;
}

function TestNotFound() {
  useDocumentTitle('Test not found');
  return (
    <div className="mx-auto flex max-w-md flex-col items-center pt-[14vh] text-center">
      <h1 className="text-xl font-semibold tracking-tight">Test not found</h1>
      <p className="mt-2 text-ink-secondary">
        This test does not exist. It may have been deleted, or the address may be mistyped.
      </p>
      <Button to="/admin" className="mt-6">
        Go to tests
      </Button>
    </div>
  );
}
