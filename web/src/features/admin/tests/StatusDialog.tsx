import type { ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { TestStatus } from '../../../../../shared/constants';
import type { TestDetail } from '../../../../../shared/types';
import { Alert, Button, ConfirmDialog, Dialog, useToast } from '../../../components/ui';
import { api, isApiError } from '../../../lib/api';
import { formatDateTimeZone, formatMinutes, plural } from '../../../lib/format';
import { errorMessage } from '../../../lib/forms';
import { queryKeys } from '../../../lib/queryClient';
import { PublishBlockers } from './PublishBlockers';
import { useStoreTest } from './useStoreTest';
import { marksText, testPhase } from './wording';

const FAILED: Record<TestStatus, string> = {
  published: 'The test was not published',
  closed: 'The test was not closed',
  draft: 'The test is still published',
};

/** Confirms publishing, closing, re-opening or taking back a test, and says what it means for candidates. */
export function StatusDialog({
  test,
  next,
  onClose,
}: {
  test: TestDetail;
  next: TestStatus;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const storeTest = useStoreTest();
  const toast = useToast();

  const change = useMutation({
    mutationFn: () =>
      api('POST /api/admin/tests/:id/status', { params: { id: test.id }, body: { status: next } }),
    onSuccess: ({ test: updated }) => {
      storeTest(updated);
      toast.success(doneText(test, next));
      onClose();
    },
    // The refusal means that what this page knows about the test is out of date.
    onError: () => queryClient.invalidateQueries({ queryKey: queryKeys.tests.one(test.id) }),
  });

  const refused = isApiError(change.error, 'not_publishable')
    ? (change.error.details as { blockers?: string[] } | undefined)?.blockers
    : undefined;
  const blockers = next === 'published' ? (refused ?? test.publishBlockers) : [];

  if (blockers.length > 0) {
    return (
      <Dialog
        open
        onClose={onClose}
        title={`“${test.title}” cannot be published yet`}
        description="Fix the following first, then publish the test."
        footer={
          <>
            <Button onClick={onClose}>Close</Button>
            <Button
              variant="primary"
              to={`/admin/tests/${test.id}/questions`}
              onClick={onClose}
              data-autofocus
            >
              Go to questions
            </Button>
          </>
        }
      >
        <PublishBlockers testId={test.id} blockers={blockers} onFollow={onClose} />
      </Dialog>
    );
  }

  const { title, message, confirmLabel, body } = describe(test, next, onClose);
  return (
    <ConfirmDialog
      open
      title={title}
      message={message}
      confirmLabel={confirmLabel}
      loading={change.isPending}
      onConfirm={() => change.mutate()}
      onCancel={onClose}
    >
      {(body || change.isError) && (
        <div className="space-y-3">
          {body}
          {change.isError && (
            <Alert tone="danger" title={FAILED[next]}>
              {errorMessage(change.error)}
            </Alert>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}

function doneText(test: TestDetail, next: TestStatus): string {
  if (next === 'closed') return 'Test closed. Nobody can start it any more.';
  if (next === 'draft') return 'Test is a draft again. Candidates cannot start it.';
  switch (testPhase({ ...test, status: 'published' })) {
    case 'scheduled':
      return `Test published. Candidates can start from ${formatDateTimeZone(test.startsAt)}.`;
    case 'ended':
      return 'Test published, but its start window has ended.';
    default:
      return 'Test published. Candidates can start now.';
  }
}

function describe(
  test: TestDetail,
  next: TestStatus,
  onClose: () => void,
): { title: string; message: string; confirmLabel: string; body?: ReactNode } {
  if (next === 'closed') {
    return {
      title: `Close “${test.title}”?`,
      message: 'Nobody can start the test after this. You can re-open it at any time.',
      confirmLabel: 'Close test',
      body: test.inProgressCount > 0 && (
        <Alert tone="info">
          {plural(test.inProgressCount, 'candidate is', 'candidates are')} taking the test and can finish. To
          end their attempts now, use Force submit on the Results tab.
        </Alert>
      ),
    };
  }
  if (next === 'draft') {
    return {
      title: `Move “${test.title}” back to draft?`,
      message:
        'Candidates who open their link are told that the test is not open yet. Registered candidates and their links stay.',
      confirmLabel: 'Move to draft',
    };
  }

  const again = test.status === 'closed';
  const phase = testPhase({ ...test, status: 'published' });
  return {
    title: again ? `Re-open “${test.title}”?` : `Publish “${test.title}”?`,
    message: {
      open: 'Candidates can start as soon as you confirm.',
      scheduled: `Candidates can start from ${formatDateTimeZone(test.startsAt)}.`,
      ended: 'Candidates see the test, but nobody can start it: its start window is over.',
      draft: '',
      closed: '',
    }[phase],
    confirmLabel: again ? 'Re-open test' : 'Publish test',
    body: (
      <>
        {phase === 'ended' && (
          <Alert tone="warning" title={`The start window ended ${formatDateTimeZone(test.endsAt)}`}>
            <Link
              to={`/admin/tests/${test.id}/settings#access`}
              onClick={onClose}
              className="font-medium text-accent-strong underline"
            >
              Change the start window in Settings
            </Link>
          </Alert>
        )}
        <ul className="list-disc space-y-1 pl-5 text-ink-secondary">
          <li>
            {plural(test.questionCounts.total, 'question')}, {marksText(test.totalMarks)},{' '}
            {formatMinutes(test.durationMinutes)}
          </li>
          <li>{whoCanStart(test)}</li>
          {!test.hasAttempts && (
            <li>
              Once the first candidate has started, you can still correct questions but no longer add or
              delete them.
            </li>
          )}
        </ul>
      </>
    ),
  };
}

function whoCanStart(test: TestDetail): string {
  if (test.accessMode === 'open') {
    return test.accessCode
      ? 'Anyone with the share link and the access code can register'
      : 'Anyone with the share link can register';
  }
  return test.candidateCount === 0
    ? 'Invite-only, and no candidates have been added yet. Add them on the Candidates tab.'
    : `Invite-only: ${plural(test.candidateCount, 'candidate')} with a personal link`;
}
