/** Queries and writes of the Questions tab. */
import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Question } from '../../../../../../shared/types';
import { useConfirm, useToast } from '../../../../components/ui';
import { api, isApiError } from '../../../../lib/api';
import { errorMessage } from '../../../../lib/forms';
import { queryKeys } from '../../../../lib/queryClient';
import { moveItem } from './order';
import type { RouteResponse } from '../../../../../../shared/api';

type QuestionsResponse = RouteResponse<'GET /api/admin/tests/:id/questions'>;

export function useTestDetail(testId: number) {
  return useQuery({
    queryKey: queryKeys.tests.detail(testId),
    queryFn: ({ signal }) => api('GET /api/admin/tests/:id', { params: { id: testId }, signal }),
    select: (data) => data.test,
  });
}

export function useQuestions(testId: number) {
  return useQuery({
    queryKey: queryKeys.tests.questions(testId),
    queryFn: ({ signal }) => api('GET /api/admin/tests/:id/questions', { params: { id: testId }, signal }),
    select: (data) => data.questions,
  });
}

/** Refreshes everything that shows question counts, marks or publish blockers. */
export function useRefreshTest() {
  const queryClient = useQueryClient();
  return useCallback(
    () => void queryClient.invalidateQueries({ queryKey: queryKeys.tests.all }),
    [queryClient],
  );
}

export function useSetQuestions(testId: number) {
  const queryClient = useQueryClient();
  return useCallback(
    (change: (questions: Question[]) => Question[]) =>
      queryClient.setQueryData<QuestionsResponse>(
        queryKeys.tests.questions(testId),
        (data) => data && { questions: change(data.questions) },
      ),
    [queryClient, testId],
  );
}

export type MoveTarget = { to: number } | { by: 1 | -1 };

export function useReorder(testId: number) {
  const queryClient = useQueryClient();
  const refresh = useRefreshTest();
  const toast = useToast();
  const mutationKey = ['admin', 'tests', testId, 'reorder'];

  const { mutate } = useMutation({
    mutationKey,
    // Quick clicks on "Move down" send one order each; they must reach the server in the order they were made.
    scope: { id: `reorder-${testId}` },
    mutationFn: (orderedIds: number[]) =>
      api('POST /api/admin/tests/:id/questions/reorder', { params: { id: testId }, body: { orderedIds } }),
    onError: (error) => toast.error('Could not save the new order', { description: errorMessage(error) }),
    onSettled: () => {
      // The list already shows the newest order; a reload in between would make it jump back.
      if (queryClient.isMutating({ mutationKey }) === 1) refresh();
    },
  });

  /** Shows the new order at once and saves it. */
  const saveOrder = useCallback(
    (ordered: Question[]) => {
      const queryKey = queryKeys.tests.questions(testId);
      void queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<QuestionsResponse>(queryKey, {
        questions: ordered.map((question, position) => ({ ...question, position })),
      });
      mutate(ordered.map((q) => q.id));
    },
    [mutate, queryClient, testId],
  );

  /**
   * Works on the cached list, not on the rendered one: a second key press can arrive before the page shows
   * the result of the first. Returns the old and new index, or null when the question cannot move there.
   */
  const move = useCallback(
    (id: number, target: MoveTarget): { from: number; to: number } | null => {
      const questions = queryClient.getQueryData<QuestionsResponse>(
        queryKeys.tests.questions(testId),
      )?.questions;
      const from = questions?.findIndex((q) => q.id === id) ?? -1;
      const to = 'to' in target ? target.to : from + target.by;
      if (!questions || from < 0 || to === from || to < 0 || to >= questions.length) return null;
      saveOrder(moveItem(questions, from, to));
      return { from, to };
    },
    [queryClient, saveOrder, testId],
  );

  return { move, saveOrder };
}

export function useDeleteQuestion(testId: number) {
  const setQuestions = useSetQuestions(testId);
  const refresh = useRefreshTest();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ id }: { id: number; label: string }) =>
      api('DELETE /api/admin/questions/:id', { params: { id } }),
    onSuccess: (_data, { id, label }) => {
      setQuestions((questions) => questions.filter((q) => q.id !== id));
      toast.success('Question deleted', { description: label });
    },
    onError: (error) => {
      if (isApiError(error, 'not_found')) toast.info('This question was already deleted');
      else toast.error('Could not delete the question', { description: errorMessage(error) });
    },
    // Also after a failure: the usual reason is that something changed on the server.
    onSettled: refresh,
  });
}

/** What deleting a question destroys, for the confirmation. */
export function useConfirmDelete() {
  const confirm = useConfirm();
  return (question: Question, number: number, label: string, leavesPublishedTestEmpty: boolean) => {
    const parts =
      question.type === 'mcq'
        ? ` with its ${question.config.options.length} options and answer key`
        : question.type === 'coding'
          ? ` with its ${question.testCases.length === 1 ? 'test case' : `${question.testCases.length} test cases`}, starter code and reference solution`
          : question.config.modelAnswer
            ? ' with its model answer'
            : '';
    return confirm({
      title: `Delete question ${number}?`,
      message: `“${label}” will be deleted${parts}. This cannot be undone.${
        leavesPublishedTestEmpty
          ? ' It is the last question of a published test: candidates who start now would see an empty test.'
          : ''
      }`,
      confirmLabel: 'Delete question',
      tone: 'danger',
    });
  };
}
