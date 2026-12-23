/** Which edits still have to be applied to submitted answers, and what a re-grade changed. */
import type { ResultsResponse } from '../../../../../../shared/types';

const keyOf = (testId: number) => `regrade-needed:${testId}`;

/**
 * Ids of questions edited since the last re-grade. Kept for the browser tab: the server does not track it,
 * and the reminder must survive a look at the Results tab or a reload.
 */
export function loadEditedQuestions(testId: number): number[] {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(keyOf(testId)) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is number => typeof id === 'number') : [];
  } catch {
    return [];
  }
}

export function storeEditedQuestions(testId: number, ids: readonly number[]): void {
  try {
    if (ids.length === 0) sessionStorage.removeItem(keyOf(testId));
    else sessionStorage.setItem(keyOf(testId), JSON.stringify(ids));
  } catch {
    // Only the reminder after a reload is lost; "Re-grade answers" stays in the menu.
  }
}

export interface GradingProgress {
  submitted: number;
  waiting: number;
}

export function gradingProgress(results: ResultsResponse): GradingProgress {
  const submitted = results.rows.filter((r) => r.attempt?.status === 'submitted');
  return {
    submitted: submitted.length,
    waiting: submitted.filter((r) => r.attempt!.gradingStatus === 'pending').length,
  };
}

export interface ScoreChanges {
  compared: number;
  raised: number;
  lowered: number;
  /** Same score, but out of a different maximum. */
  maximumOnly: number;
}

/** Compares attempts that were submitted before the re-grade; later submissions already used the new key. */
export function compareScores(before: ResultsResponse, after: ResultsResponse): ScoreChanges {
  const old = new Map(
    before.rows.flatMap((r) => (r.attempt?.status === 'submitted' ? [[r.attempt.id, r.attempt]] : [])),
  );
  const changes: ScoreChanges = { compared: 0, raised: 0, lowered: 0, maximumOnly: 0 };
  for (const { attempt } of after.rows) {
    const previous = attempt && old.get(attempt.id);
    if (!previous || attempt.status !== 'submitted') continue;
    changes.compared += 1;
    const difference = (attempt.score ?? 0) - (previous.score ?? 0);
    if (difference > 0) changes.raised += 1;
    else if (difference < 0) changes.lowered += 1;
    else if (attempt.maxScore !== previous.maxScore) changes.maximumOnly += 1;
  }
  return changes;
}
