/** Attempts, ratings and events in words, shared by the results list, the report and the grading queue. */
import { SUBMIT_REASON_LABELS, type QuestionType, type SubmitReason } from '../../../../../shared/constants';
import { INTEGRITY_THRESHOLDS } from '../../../../../shared/integrity';
import {
  EVENT_RULE,
  PROCTOR_EVENT_TYPES,
  PROCTOR_EVENTS,
  eventDef,
  type ProctorEventType,
  type Severity,
} from '../../../../../shared/proctor';
import type { AttemptSummary, ProctorEvent, ProctoringSettings, Question } from '../../../../../shared/types';
import type { Tone } from '../../../components/ui';
import { formatDuration, formatNumber, plural } from '../../../lib/format';

export const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: 'MCQ',
  subjective: 'Written',
  coding: 'Coding',
};

export const RESULTS = ['pass', 'fail', 'pending'] as const;
export type AttemptResult = (typeof RESULTS)[number];

export const RESULT_LOOK: Record<AttemptResult, { label: string; tone: Tone }> = {
  pass: { label: 'Pass', tone: 'success' },
  fail: { label: 'Fail', tone: 'danger' },
  pending: { label: 'Pending', tone: 'neutral' },
};

/**
 * Pass, fail or pending exactly as the API decides it; null when there is nothing to decide. `passed` is
 * null both while marks are missing and when the test has no pass mark, so the grading state tells the two
 * apart. A test without a pass mark also reads "pending" here until graded: callers hide the result then.
 */
export function attemptResult(attempt: AttemptSummary): AttemptResult | null {
  if (attempt.status !== 'submitted') return null;
  if (attempt.passed !== null) return attempt.passed ? 'pass' : 'fail';
  return attempt.gradingStatus === 'complete' ? null : 'pending';
}

/** How an attempt ended, short enough for the second line of a table cell. */
export const END_REASON: Record<SubmitReason, string> = {
  candidate: 'By the candidate',
  time_expired: 'Time ran out',
  violation_limit: 'Violation limit reached',
  admin: 'By an admin',
};

export const GRADING_LABELS = {
  pending: 'Code being graded',
  needs_review: 'Needs marks',
  complete: 'Fully graded',
} as const;

export const SEVERITY_LOOK: Record<Severity, { label: string; plural: string; tone: Tone }> = {
  violation: { label: 'Violation', plural: 'Violations', tone: 'danger' },
  warning: { label: 'Warning', plural: 'Warnings', tone: 'warning' },
  info: { label: 'Information', plural: 'Information', tone: 'neutral' },
};

/** "just now", "3 min ago", "2 h ago". For a last contact, where seconds do not matter. */
export function timeAgo(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'less than a minute ago';
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

/** The title, or the first line of the text without Markdown signs. Cut by CSS where space is short. */
export function questionLabel(question: Question): string {
  if (question.title.trim()) return question.title.trim();
  const line =
    question.body
      .replace(/^\s*```.*$/gm, '')
      .split('\n')
      .find((l) => l.trim() !== '') ?? '';
  const text = line
    .replace(/^\s*(#{1,6}|[-*+>]|\d+\.)\s+/, '')
    .replace(/(\*\*|__|`)/g, '')
    .trim();
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

// ───────────────────────────── integrity ─────────────────────────────

type Rated = Pick<AttemptSummary, 'integrity' | 'violationCount' | 'awayMs' | 'eventCounts' | 'submitReason'>;

/** Why the attempt has its rating: the same conditions as rateIntegrity() in shared/integrity.ts. */
export function integrityReasons(attempt: Rated): string[] {
  const { violationCount, awayMs, eventCounts, submitReason } = attempt;
  const count = (type: ProctorEventType) => eventCounts[type] ?? 0;
  if (attempt.integrity === 'suspicious') {
    const reasons: string[] = [];
    if (submitReason === 'violation_limit')
      reasons.push('The test was submitted automatically because the violation limit was reached.');
    if (violationCount >= INTEGRITY_THRESHOLDS.suspiciousViolations)
      reasons.push(
        `${plural(violationCount, 'violation')} recorded (${INTEGRITY_THRESHOLDS.suspiciousViolations} or more count as suspicious).`,
      );
    if (awayMs >= INTEGRITY_THRESHOLDS.suspiciousAwayMs)
      reasons.push(
        `${formatDuration(awayMs)} away from the test in total (${formatDuration(INTEGRITY_THRESHOLDS.suspiciousAwayMs)} or more counts as suspicious).`,
      );
    if (count('multiple_monitors') > 0) reasons.push('An extra monitor was connected during the test.');
    if (count('session_takeover') > 0)
      reasons.push('The test was opened on another device or browser while the first was still active.');
    return reasons;
  }
  if (attempt.integrity === 'review') {
    const reasons: string[] = [];
    if (violationCount > 0)
      reasons.push(
        `${plural(violationCount, 'violation')} recorded, below the ${INTEGRITY_THRESHOLDS.suspiciousViolations} that count as suspicious.`,
      );
    const warnings = PROCTOR_EVENT_TYPES.filter(
      (type) => PROCTOR_EVENTS[type].severity === 'warning' && count(type) > 0,
    );
    if (warnings.length > 0) {
      const names = warnings.map((type) => PROCTOR_EVENTS[type].label.toLowerCase());
      reasons.push(`Warnings recorded: ${names.join(', ')}.`);
    }
    return reasons;
  }
  return ['No violations and no warnings were recorded.'];
}

const RULE_LABELS: Record<NonNullable<(typeof EVENT_RULE)[ProctorEventType]>, string> = {
  detectTabSwitch: 'leaving the tab or window',
  requireFullscreen: 'leaving fullscreen',
  blockMultipleMonitors: 'extra monitors',
  blockCopyPaste: 'copy and paste',
  desktopOnly: 'phones and tablets',
};

/** Rules that are switched off, because "0 violations" means something else when nobody was looking. */
export function rulesOff(proctoring: ProctoringSettings): string[] {
  const rules = [...new Set(Object.values(EVENT_RULE))];
  return rules.filter((rule) => !proctoring[rule]).map((rule) => RULE_LABELS[rule]);
}

export interface EventTotal {
  type: ProctorEventType;
  severity: Severity;
  label: string;
  count: number;
  /** Known durations of an episode type; null for events without one. */
  totalMs: number | null;
}

/** Violations and warnings by kind, in the order of the taxonomy. */
export function eventTotals(events: readonly ProctorEvent[]): EventTotal[] {
  return PROCTOR_EVENT_TYPES.flatMap((type) => {
    const ofType = events.filter((event) => event.type === type);
    const { severity, label, episode } = eventDef(type);
    if (ofType.length === 0 || severity === 'info') return [];
    const totalMs = episode ? ofType.reduce((sum, event) => sum + (event.durationMs ?? 0), 0) : null;
    return [{ type, severity, label, count: ofType.length, totalMs }];
  });
}

// ───────────────────────────── events ─────────────────────────────

/** The duration column: a length of time, or that the episode never ended. Null for moments. */
export function eventDuration(event: ProctorEvent, submitted: boolean): string | null {
  if (event.durationMs !== null) return formatDuration(event.durationMs);
  if (!eventDef(event.type).episode) return null;
  if (event.type === 'multiple_monitors') return submitted ? 'Not removed' : 'Still connected';
  if (event.type === 'connection_lost') return submitted ? 'Did not come back' : 'Still offline';
  return submitted ? 'Did not return' : 'Still away';
}

/**
 * What the event was about, in words. Details written by the candidate's browser are not trusted to have a
 * particular shape: known ones are used, everything else is left out.
 */
export function eventDetails(event: ProctorEvent): string {
  const meta = event.meta ?? {};
  const text = (key: string) => (typeof meta[key] === 'string' ? (meta[key] as string).trim() : '');
  const amount = (key: string) => {
    const value = meta[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  };
  const by = text('by') ? ` by ${text('by')}` : '';
  const parts: string[] = [];

  switch (event.type) {
    case 'paste_blocked':
    case 'copy_blocked':
    case 'cut_blocked':
    case 'drop_blocked':
      if (amount('length')) parts.push(`${plural(amount('length'), 'character')} of text.`);
      if (amount('files')) parts.push(`${plural(amount('files'), 'file')}.`);
      break;
    case 'shortcut_blocked': {
      // The exam client writes "Mod" for the key that is Ctrl on Windows and Command on a Mac.
      const keys = (text('combo') || text('key')).replace(/\bMod\b/g, 'Ctrl/Cmd');
      if (keys) parts.push(`Keys: ${keys}.`);
      if (meta.prevented === false) parts.push('Browsers do not let a page block this key.');
      break;
    }
    case 'connection_lost':
      if (meta.untilSubmission === true) parts.push('Still offline when the test ended.');
      break;
    case 'ip_changed':
      if (text('from') && text('to')) parts.push(`From ${text('from')} to ${text('to')}.`);
      break;
    case 'submitted': {
      const reason = text('reason');
      if (Object.hasOwn(SUBMIT_REASON_LABELS, reason))
        return `${SUBMIT_REASON_LABELS[reason as SubmitReason]}.`;
      break;
    }
    case 'time_extended':
      if (amount('minutes')) return `${plural(amount('minutes'), 'minute')} added${by}.`;
      break;
    case 'reopened':
      if (amount('minutes')) return `Reopened${by} with ${plural(amount('minutes'), 'minute')} on the clock.`;
      break;
    default:
      break;
  }
  const also = text('also')
    .split(',')
    .filter((type): type is ProctorEventType => Object.hasOwn(PROCTOR_EVENTS, type))
    .map((type) => PROCTOR_EVENTS[type].label.toLowerCase());
  if (also.length > 0) parts.push(`At the same time: ${also.join(', ')}.`);
  if (amount('suppressedRepeats'))
    parts.push(`Repeated ${formatNumber(amount('suppressedRepeats'))} more times shortly before.`);
  return parts.length > 0 ? parts.join(' ') : eventDef(event.type).description;
}

/** "+12:05", the offset from the start of the attempt. */
export function eventOffset(event: ProctorEvent, startedAt: number): string {
  return `+${formatDuration(Math.max(0, event.occurredAt - startedAt))}`;
}
