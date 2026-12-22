/**
 * Attempt lifecycle — the only code that ends an attempt or writes server-sourced proctor events.
 * Used by the exam module (submit, violation limit), the results module (force-submit, extend, reopen)
 * and the deadline sweeper.
 */
import type { AppContext } from '../../context';
import type { SubmitReason } from '../../../shared/constants';
import type { ProctorEventType } from '../../../shared/proctor';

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
  _ctx: AppContext,
  _attemptId: number,
  _type: ProctorEventType,
  _options?: ServerEventOptions,
): void {
  throw new Error('not implemented'); // TODO(lifecycle)
}

/**
 * Ends an in-progress attempt: status → submitted, submit_reason, submitted_at (default ctx.now()),
 * a `submitted` timeline event, then scoring via gradeAttemptOnSubmit — all in one transaction — and
 * finally ctx.kickGrader(). Idempotent: returns false (and changes nothing) when the attempt does not
 * exist or is already submitted. Safe to call inside an outer transaction.
 */
export function finalizeAttempt(
  _ctx: AppContext,
  _attemptId: number,
  _reason: SubmitReason,
  _submittedAt?: number,
): boolean {
  throw new Error('not implemented'); // TODO(lifecycle)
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
export function startSweeper(_ctx: AppContext): SweeperHandle {
  return { stop() {}, sweepOnce: () => 0 }; // TODO(lifecycle)
}
