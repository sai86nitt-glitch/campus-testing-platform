/**
 * Attempt lifecycle — the only code that ends an attempt or writes server-sourced proctor events.
 * Used by the exam module (submit, violation limit), the results module (force-submit, extend, reopen)
 * and the deadline sweeper.
 */
import type { AppContext } from '../../context';
import { tx } from '../../db';
import { getAttemptRow } from '../../db/queries';
import type { AttemptRow } from '../../db/rows';
import { errorFields } from '../../lib/logger';
import { EXAM, type SubmitReason } from '../../../shared/constants';
import { eventDef, type ProctorEventType } from '../../../shared/proctor';
import { gradeAttemptOnSubmit } from '../grading';

export interface ServerEventOptions {
  /** Defaults to ctx.now(). */
  occurredAt?: number;
  durationMs?: number | null;
  questionId?: number | null;
  meta?: Record<string, unknown> | null;
}

/**
 * Stores a proctor event that originates on the server (lifecycle markers such as started / submitted /
 * time_extended / reopened, and server-side detections such as connection_lost, session_takeover,
 * session_resumed, ip_changed). Severity comes from shared/proctor.ts. Server events never count toward
 * the violation limit.
 */
export function recordServerEvent(
  ctx: AppContext,
  attemptId: number,
  type: ProctorEventType,
  options: ServerEventOptions = {},
): void {
  const now = ctx.now();
  ctx.db
    .prepare(
      `INSERT INTO proctor_events (attempt_id, type, severity, occurred_at, duration_ms, question_id, meta,
                                   client_event_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(
      attemptId,
      type,
      eventDef(type).severity,
      options.occurredAt ?? now,
      options.durationMs ?? null,
      options.questionId ?? null,
      options.meta ? JSON.stringify(options.meta) : null,
      now,
    );
}

/**
 * Ends an in-progress attempt: status → submitted, submit_reason, submitted_at (default ctx.now()),
 * a `submitted` timeline event, then scoring via gradeAttemptOnSubmit — all in one transaction — and
 * finally ctx.kickGrader(). Idempotent: returns false (and changes nothing) when the attempt does not
 * exist or is already submitted. Safe to call inside an outer transaction.
 */
export function finalizeAttempt(
  ctx: AppContext,
  attemptId: number,
  reason: SubmitReason,
  submittedAt?: number,
): boolean {
  const finalised = tx(ctx.db, () => {
    const attempt = getAttemptRow(ctx.db, attemptId);
    if (!attempt || attempt.status !== 'in_progress') return false;
    const at = Math.max(submittedAt ?? ctx.now(), attempt.started_at);

    // Nobody else will notice a candidate who went quiet and never came back (a later sync is what
    // records a gap), so the open-ended gap is closed here, at the moment the attempt ends.
    const lastSeenAt = attempt.last_heartbeat_at ?? attempt.started_at;
    const quietMs = at - lastSeenAt;
    if (quietMs > EXAM.heartbeatGapMs) {
      recordServerEvent(ctx, attemptId, 'connection_lost', {
        occurredAt: lastSeenAt,
        durationMs: quietMs,
        meta: { untilSubmission: true },
      });
    }

    ctx.db
      .prepare("UPDATE attempts SET status = 'submitted', submit_reason = ?, submitted_at = ? WHERE id = ?")
      .run(reason, at, attemptId);
    recordServerEvent(ctx, attemptId, 'submitted', { occurredAt: at, meta: { reason } });
    gradeAttemptOnSubmit(ctx, attemptId);
    return true;
  });
  // When the caller has its own transaction open, the jobs are not committed yet: kickGrader only
  // schedules the grading loop for a later tick, and a rolled-back caller simply leaves it nothing to do.
  if (finalised) ctx.kickGrader();
  return finalised;
}

export interface SweeperHandle {
  stop(): void;
  /** Finalises every overdue attempt now; returns how many were finalised. */
  sweepOnce(): number;
}

/**
 * Every EXAM.sweepIntervalMs, finalises attempts that are still in progress EXAM.sweepAfterMs after their
 * deadline, with reason `time_expired` and submittedAt = deadline. Also runs once at start-up.
 */
export function startSweeper(ctx: AppContext): SweeperHandle {
  const sweepOnce = (): number => {
    const overdue = ctx.db
      .prepare(
        "SELECT id, deadline_at FROM attempts WHERE status = 'in_progress' AND deadline_at <= ? ORDER BY deadline_at, id",
      )
      .all(ctx.now() - EXAM.sweepAfterMs) as Pick<AttemptRow, 'id' | 'deadline_at'>[];
    let finalised = 0;
    for (const attempt of overdue) {
      try {
        if (finalizeAttempt(ctx, attempt.id, 'time_expired', attempt.deadline_at)) finalised += 1;
      } catch (error) {
        // One broken attempt must not keep every other candidate's test open; it is retried next round.
        ctx.logger.error('Sweeper could not finalise an overdue attempt', {
          attemptId: attempt.id,
          ...errorFields(error),
        });
      }
    }
    if (finalised > 0) ctx.logger.info('Sweeper finalised overdue attempts', { count: finalised });
    return finalised;
  };

  // A failure here (for example the database being closed during shutdown) must not become an uncaught
  // exception inside a timer callback, which would take the whole process down.
  const tick = (): void => {
    try {
      sweepOnce();
    } catch (error) {
      ctx.logger.error('Sweeper run failed', errorFields(error));
    }
  };

  tick();
  const timer = setInterval(tick, EXAM.sweepIntervalMs);
  timer.unref();

  return {
    stop: () => clearInterval(timer),
    sweepOnce,
  };
}
