/**
 * Grading module — public surface.
 * Routes (relative to /api/admin): POST /python/run, POST /tests/:id/regrade.
 */
import { Router } from 'express';
import type { AppContext } from '../../context';

export function createGradingRouter(_ctx: AppContext): Router {
  return Router(); // TODO(grading module)
}

/**
 * Called by finalizeAttempt inside its transaction, right after the attempt became 'submitted'.
 * Ensures an answers row exists for every question of the test, scores MCQ answers, zero-scores blank
 * answers, queues a grading job for every non-blank coding answer, then recomputes the attempt totals.
 * Synchronous (better-sqlite3); must not await.
 */
export function gradeAttemptOnSubmit(_ctx: AppContext, _attemptId: number): void {
  throw new Error('not implemented'); // TODO(grading module)
}

/** Recomputes attempts.score, the per-type sub-totals, answered/question counts and grading_status. */
export function recomputeAttemptScore(_ctx: AppContext, _attemptId: number): void {
  throw new Error('not implemented'); // TODO(grading module)
}

/**
 * Used when an admin reopens a submitted attempt (the candidate may change answers, so nothing graded so
 * far stays valid): deletes the attempt's grading jobs, clears auto and manual scores, grader, comment and
 * grading detail of every answer, and resets the attempt's totals to the in-progress state.
 */
export function resetAttemptGrading(_ctx: AppContext, _attemptId: number): void {
  throw new Error('not implemented'); // TODO(grading module)
}

/** Re-scores all MCQ answers and re-queues all coding answers of the test's submitted attempts. */
export function regradeTest(_ctx: AppContext, _testId: number): { rescoredMcqAnswers: number; queuedCodingAnswers: number } {
  throw new Error('not implemented'); // TODO(grading module)
}

export interface GraderHandle {
  /** Stops taking jobs and waits for running ones. */
  stop(): Promise<void>;
  /** Resolves when the queue is empty and nothing is running (used by tests). */
  whenIdle(): Promise<void>;
}

/** Starts the in-process grading loop and sets ctx.kickGrader. */
export function startGrader(_ctx: AppContext): GraderHandle {
  return { stop: async () => {}, whenIdle: async () => {} }; // TODO(grading module)
}
