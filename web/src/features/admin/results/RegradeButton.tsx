import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Alert, Button, ConfirmDialog, useToast } from '../../../components/ui';
import { api } from '../../../lib/api';
import { errorMessage } from '../../../lib/forms';
import { plural } from '../../../lib/format';
import { queryKeys } from '../../../lib/queryClient';

export function RegradeButton({ testId, submitted }: { testId: number; submitted: number }) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const toast = useToast();
  const regrade = useMutation({
    mutationFn: () => api('POST /api/admin/tests/:id/regrade', { params: { id: testId } }),
    onSuccess: ({ rescoredMcqAnswers, queuedCodingAnswers }) => {
      setOpen(false);
      const mcq = `${plural(rescoredMcqAnswers, 'MCQ answer')} scored again.`;
      if (queuedCodingAnswers > 0) {
        toast.success('Re-grading started', {
          description: `${mcq} ${plural(queuedCodingAnswers, 'program')} waiting to run again; the scores change as they finish.`,
        });
      } else {
        toast.success('Re-grading finished', { description: mcq });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.tests.all });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'attempts'] });
    },
  });
  const close = () => {
    setOpen(false);
    regrade.reset();
  };

  return (
    <>
      <Button icon={RefreshCw} disabled={submitted === 0} onClick={() => setOpen(true)}>
        Re-grade
      </Button>
      <ConfirmDialog
        open={open}
        title={`Re-grade ${plural(submitted, 'submitted attempt')}?`}
        message="Use this after you corrected an answer key or a test case. MCQ answers are scored again and all submitted code runs again, which can take some minutes. Scores can go up or down. Marks and overrides given by hand stay as they are."
        confirmLabel="Re-grade"
        loading={regrade.isPending}
        onConfirm={() => regrade.mutate()}
        onCancel={close}
      >
        {regrade.isError && (
          <Alert tone="danger" title="Could not start re-grading">
            {errorMessage(regrade.error)}
          </Alert>
        )}
      </ConfirmDialog>
    </>
  );
}
