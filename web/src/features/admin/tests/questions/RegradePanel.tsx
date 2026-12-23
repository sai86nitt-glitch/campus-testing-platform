import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ResultsResponse } from '../../../../../../shared/types';
import { Alert, Button, ProgressBar } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { errorMessage } from '../../../../lib/forms';
import { formatNumber, plural } from '../../../../lib/format';
import { queryKeys } from '../../../../lib/queryClient';
import { listOf } from './model';
import {
  compareScores,
  gradingProgress,
  loadEditedQuestions,
  storeEditedQuestions,
  type ScoreChanges,
} from './regrade';

const POLL_MS = 1_500;

type Outcome = { before: ResultsResponse; rescored: number; queued: number };

/** State of the re-grade offer: which edits wait for one, the running one, and how the last one ended. */
export function useRegrade(testId: number) {
  const queryClient = useQueryClient();
  const [edited, setEdited] = useState(() => loadEditedQuestions(testId));
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [changes, setChanges] = useState<ScoreChanges | null>(null);

  const remember = (ids: number[]) => {
    setEdited(ids);
    storeEditedQuestions(testId, ids);
  };

  const fetchResults = () => api('GET /api/admin/tests/:id/results', { params: { id: testId } });

  const start = useMutation({
    mutationFn: async () => {
      // The scores before, to be able to say afterwards what changed.
      const before = await fetchResults();
      const result = await api('POST /api/admin/tests/:id/regrade', { params: { id: testId } });
      return { before, rescored: result.rescoredMcqAnswers, queued: result.queuedCodingAnswers };
    },
    onMutate: () => {
      setOutcome(null);
      setChanges(null);
    },
    onSuccess: (result) => {
      remember([]);
      setOutcome(result);
    },
  });

  const grading = outcome !== null && changes === null;
  const results = useQuery({
    // Its own key: the shared results key may hold data from before the re-grade.
    queryKey: [...queryKeys.tests.one(testId), 'regrade-progress'],
    queryFn: fetchResults,
    enabled: grading,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: POLL_MS,
  });

  const { data, dataUpdatedAt } = results;
  useEffect(() => {
    if (!grading || !data || dataUpdatedAt < start.submittedAt) return;
    if (gradingProgress(data).waiting > 0) return;
    setChanges(compareScores(outcome.before, data));
    // Reports and results that were loaded earlier show the old scores.
    void queryClient.invalidateQueries({ queryKey: queryKeys.tests.all });
    void queryClient.invalidateQueries({ queryKey: ['admin', 'attempts'] });
  }, [grading, data, dataUpdatedAt, outcome, queryClient, start.submittedAt]);

  return {
    /** Ids of questions edited since the last re-grade. */
    edited,
    markEdited: (id: number) => {
      if (!edited.includes(id)) remember([...edited, id]);
      setOutcome(null);
      setChanges(null);
    },
    dismiss: () => {
      setOutcome(null);
      setChanges(null);
    },
    start,
    outcome,
    changes,
    progress: grading && data ? gradingProgress(data) : null,
    pollError: grading ? results.error : null,
    busy: start.isPending || grading,
  };
}

export type Regrade = ReturnType<typeof useRegrade>;

export function RegradePanel({
  regrade,
  submittedCount,
  editedNumbers,
  resultsPath,
}: {
  regrade: Regrade;
  submittedCount: number;
  /** Numbers of the edited questions in the list. */
  editedNumbers: number[];
  resultsPath: string;
}) {
  const { start, outcome, changes, progress, pollError } = regrade;

  if (start.isPending || (outcome && !changes)) {
    const done = progress ? progress.submitted - progress.waiting : 0;
    return (
      <Alert title="Re-grading the submitted answers" role="status" className="mb-6">
        {pollError ? (
          `Grading continues on the server, but its progress could not be loaded. ${errorMessage(pollError)}`
        ) : outcome && progress ? (
          <>
            {formatNumber(done)} of {plural(progress.submitted, 'candidate')} graded.
            {outcome.queued > 0 && ' Code is being run again, which can take a few minutes.'}
            <ProgressBar
              label="Candidates graded"
              value={done}
              max={Math.max(1, progress.submitted)}
              className="mt-2.5 max-w-md"
            />
          </>
        ) : (
          'Applying the current answer keys, marks and test cases.'
        )}
      </Alert>
    );
  }

  if (start.isError) {
    return (
      <Alert
        tone="danger"
        title="Could not re-grade the answers"
        className="mb-6"
        action={
          <Button size="sm" onClick={() => start.mutate()}>
            Try again
          </Button>
        }
      >
        {errorMessage(start.error)} The scores still use the earlier version of the questions.
      </Alert>
    );
  }

  if (outcome && changes) {
    return (
      <Alert
        tone="success"
        role="status"
        title="Re-grade finished"
        className="mb-6"
        action={
          <span className="flex gap-2">
            <Button size="sm" to={resultsPath}>
              View results
            </Button>
            <Button size="sm" variant="ghost" onClick={regrade.dismiss}>
              Dismiss
            </Button>
          </span>
        }
      >
        {describeChanges(changes)} Checked again: {describeWork(outcome)}.
      </Alert>
    );
  }

  if (editedNumbers.length === 0 || submittedCount === 0) return null;
  return (
    <Alert
      tone="warning"
      title="Scores do not include your latest changes"
      className="mb-6"
      action={
        <Button size="sm" onClick={() => start.mutate()}>
          Re-grade
        </Button>
      }
    >
      You changed how {editedNumbers.length === 1 ? 'question' : 'questions'} {listOf(editedNumbers)}{' '}
      {editedNumbers.length === 1 ? 'is' : 'are'} scored after {plural(submittedCount, 'candidate')} had
      submitted. Re-grade to score those answers again. Marks given by hand stay as they are.
    </Alert>
  );
}

function describeWork({ rescored, queued }: Outcome): string {
  const parts = [
    ...(rescored > 0 ? [plural(rescored, 'multiple choice answer')] : []),
    ...(queued > 0 ? [plural(queued, 'coding answer')] : []),
  ];
  return parts.length > 0 ? listOf(parts) : 'no answers that are scored automatically';
}

export function describeChanges({ compared, raised, lowered, maximumOnly }: ScoreChanges): string {
  const changed = raised + lowered;
  const parts: string[] = [];
  if (changed === 0) parts.push(`No score changed (${plural(compared, 'candidate')} compared).`);
  else {
    const detail =
      raised && lowered
        ? `${formatNumber(raised)} higher, ${formatNumber(lowered)} lower`
        : raised
          ? 'all higher'
          : 'all lower';
    parts.push(
      changed === 1
        ? `1 of ${plural(compared, 'candidate')} has a ${raised ? 'higher' : 'lower'} score.`
        : `${formatNumber(changed)} of ${plural(compared, 'candidate')} have a new score: ${detail}.`,
    );
  }
  if (maximumOnly > 0) parts.push('The maximum score changed.');
  return parts.join(' ');
}
