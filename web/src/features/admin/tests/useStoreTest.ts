import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { TestDetail } from '../../../../../shared/types';
import { queryKeys } from '../../../lib/queryClient';

/** Puts the test returned by a write into the cache and refreshes the lists that show parts of it. */
export function useStoreTest() {
  const queryClient = useQueryClient();
  return useCallback(
    (test: TestDetail) => {
      const key = queryKeys.tests.detail(test.id);
      // A refresh that started before the write would put the old values back.
      void queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, { test });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tests.list });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tests.results(test.id) });
    },
    [queryClient],
  );
}
