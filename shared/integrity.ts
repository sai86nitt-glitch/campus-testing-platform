/** Integrity rating shown in the console and the Excel report (SPEC §7). */
import type { SubmitReason } from './constants';
import { AWAY_TYPES, PROCTOR_EVENTS, type ProctorEventType } from './proctor';
import type { IntegrityRating } from './types';

export const INTEGRITY_THRESHOLDS = {
  suspiciousViolations: 3,
  suspiciousAwayMs: 60_000,
} as const;

export const INTEGRITY_LABELS: Record<IntegrityRating, string> = {
  clean: 'Clean',
  review: 'Review',
  suspicious: 'Suspicious',
};

export interface IntegrityInput {
  violationCount: number;
  awayMs: number;
  eventCounts: Partial<Record<ProctorEventType, number>>;
  submitReason: SubmitReason | null;
}

export function rateIntegrity(input: IntegrityInput): IntegrityRating {
  const count = (t: ProctorEventType) => input.eventCounts[t] ?? 0;
  if (
    input.violationCount >= INTEGRITY_THRESHOLDS.suspiciousViolations ||
    input.awayMs >= INTEGRITY_THRESHOLDS.suspiciousAwayMs ||
    input.submitReason === 'violation_limit' ||
    count('multiple_monitors') > 0 ||
    count('session_takeover') > 0
  ) {
    return 'suspicious';
  }
  const warnings = (Object.keys(input.eventCounts) as ProctorEventType[]).some(
    (t) => PROCTOR_EVENTS[t]?.severity === 'warning' && count(t) > 0,
  );
  if (input.violationCount > 0 || warnings) return 'review';
  return 'clean';
}

/** Sums durations of away-type events. Episodes that never ended are counted up to `openEndedUntil`. */
export function totalAwayMs(
  events: { type: ProctorEventType; occurredAt: number; durationMs: number | null }[],
  openEndedUntil: number,
): number {
  let total = 0;
  for (const e of events) {
    if (!AWAY_TYPES.includes(e.type)) continue;
    total += e.durationMs ?? Math.max(0, openEndedUntil - e.occurredAt);
  }
  return total;
}
