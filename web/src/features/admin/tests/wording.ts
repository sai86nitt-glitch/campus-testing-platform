/** Sentences about a test that several screens share. */
import type { ProctoringSettings, TestSummary } from '../../../../../shared/types';
import { formatDateTime, formatDateTimeZone, formatScore, plural } from '../../../lib/format';

export type Phase =
  /** Not visible to candidates. */
  | 'draft'
  /** Candidates can start now. */
  | 'open'
  /** Published, but its window has not opened yet. */
  | 'scheduled'
  /** Published, but its window is over. */
  | 'ended'
  | 'closed';

/** What the status and the window mean together, for candidates who want to start (SPEC §4). */
export function testPhase(
  test: Pick<TestSummary, 'status' | 'startsAt' | 'endsAt'>,
  now: number = Date.now(),
): Phase {
  if (test.status !== 'published') return test.status;
  if (test.startsAt !== null && now < test.startsAt) return 'scheduled';
  if (test.endsAt !== null && now > test.endsAt) return 'ended';
  return 'open';
}

/** "Any time" or the two ends of the start window. */
export function windowText(
  test: Pick<TestSummary, 'startsAt' | 'endsAt'>,
  options: { zone?: boolean } = {},
): string {
  const { startsAt, endsAt } = test;
  // The zone once, at the end: both ends are in the viewer's own zone.
  const last = options.zone ? formatDateTimeZone : formatDateTime;
  if (startsAt !== null && endsAt !== null) return `${formatDateTime(startsAt)} to ${last(endsAt)}`;
  if (startsAt !== null) return `From ${last(startsAt)}`;
  if (endsAt !== null) return `Until ${last(endsAt)}`;
  return 'Any time';
}

/** Marks can be fractions, which plural() would round. */
export const marksText = (marks: number): string => `${formatScore(marks)} ${marks === 1 ? 'mark' : 'marks'}`;

/** "a", "a and b", "a, b and c". */
export function joinWords(parts: readonly string[]): string {
  if (parts.length < 2) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

type Counts = Pick<TestSummary, 'questionCounts' | 'candidateCount' | 'startedCount' | 'inProgressCount'>;

/** Exactly what "Delete test" destroys. */
export function deletionText(test: Counts): string {
  const parts = [
    test.questionCounts.total > 0 && plural(test.questionCounts.total, 'question'),
    test.candidateCount > 0 && `${plural(test.candidateCount, 'candidate')} with their personal links`,
    test.startedCount > 0 &&
      `${plural(test.startedCount, 'attempt')} with all answers, scores and proctoring records`,
  ].filter((part) => part !== false);
  if (parts.length === 0) return 'It has no questions and no candidates. This cannot be undone.';
  return `This also deletes ${joinWords(parts)}. This cannot be undone.`;
}

export type ProctoringRule = Exclude<keyof ProctoringSettings, 'maxViolations'>;

interface RuleText {
  rule: ProctoringRule;
  label: string;
  /** What the candidate experiences. */
  effect: string;
  /** What the rule cannot see (SPEC §7, "Honest limits"). */
  limit: string;
  /** One line for the overview. */
  summary: string;
}

export const PROCTORING_RULES: readonly RuleText[] = [
  {
    rule: 'detectTabSwitch',
    label: 'Record leaving the test',
    effect:
      'Each time a candidate switches to another tab, window or program, it is recorded with the time away, counts as a violation, and the candidate is told so.',
    limit: 'It cannot see what they opened, or a phone or another person next to them.',
    summary: 'Leaving the test tab or window is recorded as a violation, with the time away.',
  },
  {
    rule: 'requireFullscreen',
    label: 'Require fullscreen',
    effect:
      'The test runs in fullscreen. Leaving it counts as a violation and hides the questions until the candidate returns to fullscreen.',
    limit: 'It cannot stop screen recording, remote-desktop tools or a virtual machine.',
    summary: 'The test runs in fullscreen. Leaving it is a violation and hides the questions.',
  },
  {
    rule: 'blockMultipleMonitors',
    label: 'Allow one screen only',
    effect:
      'Candidates cannot start while a second screen is connected. Connecting one during the test counts as a violation and hides the questions until it is removed. Only Chrome and Edge can check this, so other browsers are refused.',
    limit: 'It cannot detect a mirrored display or a separate device.',
    summary: 'A second screen blocks the test. Candidates must use Chrome or Edge.',
  },
  {
    rule: 'blockCopyPaste',
    label: 'Block copy and paste',
    effect:
      'Copy, cut, paste, drag and drop and right-click are blocked and recorded as warnings, not violations. Candidates can still copy and paste text within the test, for example their own code.',
    limit: 'It cannot stop them from typing out an answer read elsewhere, or using a browser extension.',
    summary: 'Copying out of the test and pasting into it are blocked and recorded.',
  },
  {
    rule: 'desktopOnly',
    label: 'Computers only',
    effect: 'Phones and tablets are refused before the test starts.',
    limit: 'It goes by what the browser reports, and cannot see a phone used next to the computer.',
    summary: 'Phones and tablets are refused.',
  },
];

export function violationLimitText(maxViolations: number): string {
  return maxViolations === 0
    ? 'Violations are recorded only. The test is never submitted because of them.'
    : `The test is submitted automatically after ${plural(maxViolations, 'violation')}.`;
}

/** The rules whose events are violations; without any of them the limit has nothing to count. */
export function countsViolations(p: ProctoringSettings): boolean {
  return p.detectTabSwitch || p.requireFullscreen || p.blockMultipleMonitors;
}
