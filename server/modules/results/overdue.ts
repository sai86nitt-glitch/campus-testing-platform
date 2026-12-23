/**
 * Overdue attempts are finalised before anything is read from or done to them, so an admin never sees
 * (or acts on) an attempt that is still "in progress" after its time is up, whatever the sweeper is doing.
 */
import type { AppContext } from '../../context';
import { getAttemptRow } from '../../db/queries';
import type { AttemptRow } from '../../db/rows';
import { notFound } from '../../lib/errors';
import { EXAM } from '../../../shared/constants';
import { finalizeAttempt } from '../lifecycle';

export function finalizeOverdueAttempts(ctx: AppContext, testId: number): void {
  const overdue = ctx.db
    .prepare(
      `SELECT id, deadline_at FROM attempts
        WHERE test_id = ? AND status = 'in_progress' AND deadline_at < ?
        ORDER BY deadline_at, id`,
    )
    .all(testId, ctx.now() - EXAM.submitGraceMs) as Pick<AttemptRow, 'id' | 'deadline_at'>[];
  for (const attempt of overdue) finalizeAttempt(ctx, attempt.id, 'time_expired', attempt.deadline_at);
}

/** The attempt in its current state (finalised first when it is overdue); 404 when it does not exist. */
export function requireCurrentAttempt(ctx: AppContext, attemptId: number): AttemptRow {
  const attempt = getAttemptRow(ctx.db, attemptId);
  if (!attempt) throw notFound('Attempt');
  if (attempt.status !== 'in_progress' || ctx.now() <= attempt.deadline_at + EXAM.submitGraceMs) {
    return attempt;
  }
  finalizeAttempt(ctx, attempt.id, 'time_expired', attempt.deadline_at);
  return getAttemptRow(ctx.db, attemptId)!;
}
