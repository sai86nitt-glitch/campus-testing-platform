/** Queries of this feature and how the cached copies follow a change without loading everything again. */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AnswerReview,
  AttemptReport,
  AttemptSummary,
  ResultsResponse,
} from '../../../../../shared/types';
import { api } from '../../../lib/api';
import { queryKeys } from '../../../lib/queryClient';

/** While someone is taking the test: often enough for time left and connection, light enough for 2,000 rows. */
export const LIVE_REFRESH_MS = 10_000;
/** While submitted code is being graded, which usually takes seconds. */
export const GRADING_REFRESH_MS = 4_000;

/** Refreshes by itself while something is happening. React Query pauses the interval in a hidden tab. */
export function resultsRefresh(data: ResultsResponse | undefined): number | false {
  if (!data) return false;
  if (data.stats.gradingPending > 0) return GRADING_REFRESH_MS;
  return data.stats.inProgress > 0 ? LIVE_REFRESH_MS : false;
}

export function reportRefresh(data: AttemptReport | undefined): number | false {
  if (!data) return false;
  if (data.attempt.status === 'in_progress') return LIVE_REFRESH_MS;
  return data.answers.some((answer) => answer.gradingPending) ? GRADING_REFRESH_MS : false;
}

export function useResults(testId: number, { live }: { live: boolean }) {
  return useQuery({
    queryKey: queryKeys.tests.results(testId),
    queryFn: ({ signal }) => api('GET /api/admin/tests/:id/results', { params: { id: testId }, signal }),
    refetchInterval: (query) => live && resultsRefresh(query.state.data),
  });
}

export const attemptReportOptions = (attemptId: number) => ({
  queryKey: queryKeys.attempt(attemptId),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api('GET /api/admin/attempts/:id', { params: { id: attemptId }, signal }),
});

/** Changes cached data but keeps its age: the server clock offset is measured against it. */
function patch<T>(queryClient: QueryClient, key: readonly unknown[], change: (data: T) => T): void {
  const updatedAt = queryClient.getQueryState(key)?.dataUpdatedAt;
  if (!updatedAt) return;
  queryClient.setQueryData<T>(key, (data) => data && change(data), { updatedAt });
}

/** Puts the figures a marking request returned into the report and the results list. */
export function applyGrade(
  queryClient: QueryClient,
  testId: number,
  { answer, attempt }: { answer: AnswerReview; attempt: AttemptSummary },
): void {
  patch<AttemptReport>(queryClient, queryKeys.attempt(attempt.id), (report) => ({
    ...report,
    attempt: { ...report.attempt, ...attempt },
    answers: report.answers.map((old) => (old.answerId === answer.answerId ? answer : old)),
  }));
  patch<ResultsResponse>(queryClient, queryKeys.tests.results(testId), (results) => ({
    ...results,
    rows: results.rows.map((row) => (row.attempt?.id === attempt.id ? { ...row, attempt } : row)),
  }));
  // The totals above the list are recalculated by the server the next time the list is opened. Fetching up
  // to 2,000 rows after every single mark would slow the marking down.
  void queryClient.invalidateQueries({ queryKey: queryKeys.tests.all, refetchType: 'none' });
}

export interface GradeRequest {
  answerId: number;
  score: number | null;
  comment: string;
}

export function useGradeAnswer(testId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ answerId, score, comment }: GradeRequest) =>
      api('PUT /api/admin/answers/:id/grade', { params: { id: answerId }, body: { score, comment } }),
    onSuccess: (result) => applyGrade(queryClient, testId, result),
  });
}
