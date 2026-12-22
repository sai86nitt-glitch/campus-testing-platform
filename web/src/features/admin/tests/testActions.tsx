import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import type { TestSummary } from '../../../../../shared/types';
import { Alert, ConfirmDialog, useToast } from '../../../components/ui';
import { api, isApiError } from '../../../lib/api';
import { plural } from '../../../lib/format';
import { errorMessage } from '../../../lib/forms';
import { queryKeys } from '../../../lib/queryClient';
import { useStoreTest } from './useStoreTest';
import { useTestDetail } from './useTest';
import { deletionText } from './wording';

/** Copies a test and opens the copy, because the next step is nearly always to edit it. */
export function useDuplicateTest() {
  const storeTest = useStoreTest();
  const navigate = useNavigate();
  const toast = useToast();
  return useMutation({
    mutationFn: (test: Pick<TestSummary, 'id' | 'title'>) =>
      api('POST /api/admin/tests/:id/duplicate', { params: { id: test.id } }),
    onSuccess: ({ test: copy }, original) => {
      storeTest(copy);
      toast.success(`Copied “${original.title}”`, {
        description: 'This is the copy: a draft with the same questions and settings and no candidates.',
      });
      void navigate(`/admin/tests/${copy.id}`);
    },
    onError: (error, original) =>
      toast.error(`Could not duplicate “${original.title}”`, { description: errorMessage(error) }),
  });
}

/** Asks before deleting a test and says what goes with it. */
export function DeleteTestDialog({
  test: known,
  onClose,
  onDeleted,
}: {
  test: TestSummary;
  onClose: () => void;
  /** Runs after the test is gone and before it leaves the cache; navigate away from its pages here. */
  onDeleted?: () => void | Promise<void>;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  // The numbers in the list may be minutes old, and they decide whether someone presses the button.
  const { data: test = known } = useTestDetail(known.id);

  const remove = useMutation({
    mutationFn: async () => {
      try {
        await api('DELETE /api/admin/tests/:id', { params: { id: known.id } });
      } catch (error) {
        // Somebody else deleted it first: the outcome is what was asked for.
        if (!isApiError(error, 'not_found')) throw error;
      }
    },
    onSuccess: async () => {
      toast.success(`Deleted “${known.title}”`);
      await onDeleted?.();
      onClose();
      queryClient.removeQueries({ queryKey: queryKeys.tests.one(known.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tests.list });
    },
  });

  return (
    <ConfirmDialog
      open
      title={`Delete “${test.title}”?`}
      message={deletionText(test)}
      confirmLabel="Delete test"
      tone="danger"
      loading={remove.isPending}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      {(test.startedCount > 0 || remove.isError) && (
        <div className="space-y-3">
          {test.inProgressCount > 0 && (
            <Alert tone="warning">
              {plural(test.inProgressCount, 'candidate is', 'candidates are')} taking this test right now and
              will be cut off.
            </Alert>
          )}
          {test.startedCount > 0 && (
            <p className="text-ink-secondary">
              If you need the results later, download the Excel report from the Results tab first.
            </p>
          )}
          {remove.isError && (
            <Alert tone="danger" title="The test was not deleted">
              {errorMessage(remove.error)}
            </Alert>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}
