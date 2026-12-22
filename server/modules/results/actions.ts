/** What an admin can do to an attempt: extend, force-submit, reopen, delete, and mark its answers. */
import type { AppContext } from '../../context';
import { tx } from '../../db';
import { audit, getAttemptRow, getQuestion, getTestRow } from '../../db/queries';
import type { AnswerRow } from '../../db/rows';
import { HttpError, notFound } from '../../lib/errors';
import type { AdminUser, AnswerReview, AttemptSummary, GradeInput } from '../../../shared/types';
import { recomputeAttemptScore, resetAttemptGrading } from '../grading';
import { finalizeAttempt, recordServerEvent } from '../lifecycle';
import { requireCurrentAttempt } from './overdue';
import { loadAnswerReview } from './reports';
import { summarizeAttempts } from './summary';

const MINUTE_MS = 60_000;

const wrongState = (message: string) => new HttpError('invalid_attempt_state', message);

export function loadAttemptSummary(ctx: AppContext, attemptId: number): AttemptSummary {
  const attempt = getAttemptRow(ctx.db, attemptId);
  if (!attempt) throw notFound('Attempt');
  const test = getTestRow(ctx.db, attempt.test_id)!;
  return summarizeAttempts(ctx, test, [attempt]).get(attempt.id)!;
}

// In every action the overdue check runs before the transaction: when it finalises the attempt and the
// action is then refused, the finalisation must stay.

export function extendAttempt(ctx: AppContext, admin: AdminUser, attemptId: number, minutes: number): void {
  const attempt = requireCurrentAttempt(ctx, attemptId);
  if (attempt.status !== 'in_progress') {
    throw wrongState('This attempt is already submitted. Reopen it to give the candidate more time.');
  }
  const extraMs = minutes * MINUTE_MS;
  tx(ctx.db, () => {
    ctx.db
      .prepare(
        'UPDATE attempts SET deadline_at = deadline_at + ?, extra_time_ms = extra_time_ms + ? WHERE id = ?',
      )
      .run(extraMs, extraMs, attemptId);
    recordServerEvent(ctx, attemptId, 'time_extended', { meta: { minutes, by: admin.name } });
    audit(ctx.db, ctx.now(), admin.id, 'attempt.extend', 'attempt', attemptId, { minutes });
  });
}

export function forceSubmitAttempt(ctx: AppContext, admin: AdminUser, attemptId: number): void {
  requireCurrentAttempt(ctx, attemptId);
  tx(ctx.db, () => {
    if (!finalizeAttempt(ctx, attemptId, 'admin')) throw wrongState('This attempt is already submitted.');
    audit(ctx.db, ctx.now(), admin.id, 'attempt.force_submit', 'attempt', attemptId);
  });
}

export function reopenAttempt(ctx: AppContext, admin: AdminUser, attemptId: number, minutes: number): void {
  const attempt = requireCurrentAttempt(ctx, attemptId);
  if (attempt.status !== 'submitted') {
    throw wrongState('This attempt is still in progress. Extend its time instead.');
  }
  const now = ctx.now();
  const extraMs = minutes * MINUTE_MS;
  tx(ctx.db, () => {
    // violation_count is the counter toward the auto-submit limit: left as it was, an attempt closed by
    // the limit would be closed again by the candidate's first sync. The recorded events stay.
    ctx.db
      .prepare(
        `UPDATE attempts SET status = 'in_progress', submit_reason = NULL, submitted_at = NULL, deadline_at = ?,
                             extra_time_ms = extra_time_ms + ?, violation_count = 0, last_heartbeat_at = ?
          WHERE id = ?`,
      )
      .run(now + extraMs, extraMs, now, attemptId);
    resetAttemptGrading(ctx, attemptId);
    recordServerEvent(ctx, attemptId, 'reopened', { meta: { minutes, by: admin.name } });
    // The scores are cleared by the reset, so the log keeps what the candidate had.
    audit(ctx.db, now, admin.id, 'attempt.reopen', 'attempt', attemptId, {
      minutes,
      submitReason: attempt.submit_reason,
      submittedAt: attempt.submitted_at,
      score: attempt.score,
      maxScore: attempt.max_score,
    });
  });
}

/** Removes the attempt with its answers, events and grading jobs (foreign keys cascade). */
export function deleteAttempt(ctx: AppContext, admin: AdminUser, attemptId: number): void {
  tx(ctx.db, () => {
    const attempt = getAttemptRow(ctx.db, attemptId);
    if (!attempt) throw notFound('Attempt');
    ctx.db.prepare('DELETE FROM attempts WHERE id = ?').run(attemptId);
    audit(ctx.db, ctx.now(), admin.id, 'attempt.delete', 'attempt', attemptId, {
      testId: attempt.test_id,
      candidateId: attempt.candidate_id,
      status: attempt.status,
      startedAt: attempt.started_at,
      submittedAt: attempt.submitted_at,
      score: attempt.score,
      maxScore: attempt.max_score,
    });
  });
}

type StoredAnswer = Pick<AnswerRow, 'attempt_id' | 'question_id' | 'manual_score' | 'grader_comment'>;

/** Sets (or, with score null, clears) the manual score of one answer and updates the attempt's totals. */
export function gradeAnswer(
  ctx: AppContext,
  admin: AdminUser,
  answerId: number,
  { score, comment }: GradeInput,
): { answer: AnswerReview; attempt: AttemptSummary } {
  const stored = ctx.db
    .prepare('SELECT attempt_id, question_id, manual_score, grader_comment FROM answers WHERE id = ?')
    .get(answerId) as StoredAnswer | undefined;
  if (!stored) throw notFound('Answer');
  const attempt = requireCurrentAttempt(ctx, stored.attempt_id);
  if (attempt.status !== 'submitted') {
    throw wrongState('This attempt is still in progress. Answers can be marked once it is submitted.');
  }
  const question = getQuestion(ctx.db, stored.question_id)!;
  if (score !== null && (score < 0 || score > question.marks)) {
    const message = `Enter a score between 0 and ${question.marks}`;
    throw new HttpError('validation_error', `score: ${message}`, { issues: [{ path: 'score', message }] });
  }

  const now = ctx.now();
  const manual = score !== null;
  tx(ctx.db, () => {
    ctx.db
      .prepare(
        'UPDATE answers SET manual_score = ?, graded_by = ?, graded_at = ?, grader_comment = ? WHERE id = ?',
      )
      .run(score, manual ? admin.id : null, manual ? now : null, comment ?? stored.grader_comment, answerId);
    recomputeAttemptScore(ctx, attempt.id);
    audit(ctx.db, now, admin.id, 'answer.grade', 'answer', answerId, {
      attemptId: attempt.id,
      questionId: question.id,
      score,
      previousManualScore: stored.manual_score,
    });
  });
  return {
    answer: loadAnswerReview(ctx.db, answerId, question),
    attempt: loadAttemptSummary(ctx, attempt.id),
  };
}
