import { useMutation } from '@tanstack/react-query';
import type { ResultRow } from '../../../../../../shared/types';
import { Alert, Button, ConfirmDialog, Dialog, useToast } from '../../../../components/ui';
import { api, isApiError } from '../../../../lib/api';
import { errorMessage } from '../../../../lib/forms';
import { useRefreshCandidates } from './useRefreshCandidates';

/** Deletes a candidate who has not started; for anyone else it explains what has to happen first. */
export function DeleteCandidateDialog({ row, onClose }: { row: ResultRow; onClose: () => void }) {
  const { candidate } = row;
  const refresh = useRefreshCandidates(candidate.testId);
  const toast = useToast();

  const remove = useMutation({
    mutationFn: () => api('DELETE /api/admin/candidates/:id', { params: { id: candidate.id } }),
    onSuccess: async () => {
      await refresh();
      toast.success(`Deleted ${candidate.name}`);
      onClose();
    },
    // They may have started, or be gone, since the table was loaded.
    onError: () => void refresh(),
  });

  if (row.attempt || isApiError(remove.error, 'has_attempt')) {
    return (
      <Dialog
        open
        onClose={onClose}
        size="sm"
        title={`${candidate.name} cannot be deleted yet`}
        footer={
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="primary" to={`/admin/tests/${candidate.testId}/results`} data-autofocus>
              Go to Results
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-ink-secondary">
          <p>
            This candidate has started the test. Deleting them would also delete their answers and score, so
            that takes a separate step.
          </p>
          <p>
            On the Results tab, open the candidate’s menu and choose <strong>Reset attempt</strong>. After
            that you can delete them here.
          </p>
        </div>
      </Dialog>
    );
  }

  return (
    <ConfirmDialog
      open
      title={`Delete ${candidate.name}?`}
      message={`${candidate.email} is removed from this test and their personal link stops working. If you add them again, they get a new link.`}
      confirmLabel="Delete candidate"
      tone="danger"
      loading={remove.isPending}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      {remove.isError && (
        <Alert tone="danger" title="The candidate was not deleted">
          {errorMessage(remove.error)}
        </Alert>
      )}
    </ConfirmDialog>
  );
}
