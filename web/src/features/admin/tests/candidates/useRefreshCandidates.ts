import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '../../../../lib/queryClient';

/** After adding, editing or deleting candidates: the rows, the counts in the header, the dashboard. */
export function useRefreshCandidates(testId: number) {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.tests.list });
    void queryClient.invalidateQueries({ queryKey: queryKeys.tests.detail(testId) });
    // Awaited, so a dialog closes over a table that already shows the change.
    await queryClient.invalidateQueries({ queryKey: queryKeys.tests.results(testId) });
  }, [queryClient, testId]);
}
