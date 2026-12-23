/** Whether a test can be started right now, and the test description every candidate page shows. */
import type { AppContext } from '../../context';
import { questionCounts, testSettings } from '../../db/queries';
import type { TestRow } from '../../db/rows';
import { HttpError } from '../../lib/errors';
import type {
  CandidateFieldSettings,
  ProctoringSettings,
  PublicTestInfo,
  TestAvailability,
  TestSettings,
} from '../../../shared/types';

type UnavailableReason = Extract<TestAvailability, { open: false }>['reason'];

/**
 * SPEC §4: only a published test can be started, and only inside its window. `endsAt` is the last moment
 * to start, so the window is inclusive at both ends.
 *
 * With `questionCount` (the candidate-facing pages pass it) a test without questions counts as not open
 * yet: publishing needs at least one question, but a published test can lose its last one, and nobody
 * should register for or start an empty paper.
 */
export function testAvailability(
  test: Pick<TestRow, 'status' | 'starts_at' | 'ends_at'>,
  now: number,
  questionCount?: number,
): TestAvailability {
  if (test.status === 'draft') return { open: false, reason: 'not_published' };
  if (test.status === 'closed') return { open: false, reason: 'closed' };
  if (test.starts_at != null && now < test.starts_at) return { open: false, reason: 'not_started_yet' };
  if (test.ends_at != null && now > test.ends_at) return { open: false, reason: 'window_closed' };
  if (questionCount === 0) return { open: false, reason: 'not_published' };
  return { open: true };
}

const UNAVAILABLE_MESSAGES: Record<UnavailableReason, string> = {
  not_published: 'This test is not open to candidates yet. Check with the organisers and try again later.',
  not_started_yet: 'This test has not started yet. Come back when the test window opens.',
  window_closed:
    'The time window for starting this test has ended. Contact the organisers if you think this is a mistake.',
  closed: 'This test is closed. Contact the organisers if you think this is a mistake.',
};

export function testNotAvailable(reason: UnavailableReason): HttpError {
  return new HttpError('test_not_available', UNAVAILABLE_MESSAGES[reason], { reason });
}

/**
 * testNotAvailable for a candidate-facing door, where a test without questions is not open either. The
 * message says what is really wrong; the reason stays one the pages already know (TestAvailability).
 */
export function unavailableError(
  test: Pick<TestRow, 'status'>,
  reason: UnavailableReason,
  questionCount: number,
): HttpError {
  if (reason !== 'not_published' || test.status === 'draft' || questionCount > 0) {
    return testNotAvailable(reason);
  }
  return new HttpError(
    'test_not_available',
    'This test has no questions yet, so it cannot be taken. Tell the organisers, then open your link again.',
    { reason },
  );
}

/** The access code a self-registering candidate must type, or null when the test has none. */
export function requiredAccessCode(test: Pick<TestRow, 'access_mode' | 'access_code'>): string | null {
  // The code guards self-registration only; invite-only tests have no registration to guard.
  if (test.access_mode !== 'open') return null;
  const code = test.access_code?.trim() ?? '';
  return code === '' ? null : code;
}

// Stored settings are merged over the defaults, so the JSON may carry keys this version does not know.
// Candidate-facing objects are rebuilt key by key and never pass such extras on.
export function publicProctoring(p: ProctoringSettings): ProctoringSettings {
  return {
    detectTabSwitch: p.detectTabSwitch,
    requireFullscreen: p.requireFullscreen,
    blockMultipleMonitors: p.blockMultipleMonitors,
    blockCopyPaste: p.blockCopyPaste,
    desktopOnly: p.desktopOnly,
    maxViolations: p.maxViolations,
  };
}

function publicCandidateFields(f: CandidateFieldSettings): CandidateFieldSettings {
  return { rollNumber: f.rollNumber, college: f.college, branch: f.branch, phone: f.phone };
}

export function publicTestInfo(
  ctx: AppContext,
  test: TestRow,
  settings: TestSettings = testSettings(test),
): PublicTestInfo {
  const now = ctx.now();
  const counts = questionCounts(ctx.db, test.id);
  return {
    title: test.title,
    description: test.description,
    durationMinutes: test.duration_minutes,
    accessMode: test.access_mode,
    questionCounts: {
      mcq: counts.mcq,
      subjective: counts.subjective,
      coding: counts.coding,
      total: counts.total,
    },
    totalMarks: counts.totalMarks,
    candidateFields: publicCandidateFields(settings.candidateFields),
    accessCodeRequired: requiredAccessCode(test) !== null,
    proctoring: publicProctoring(settings.proctoring),
    availability: testAvailability(test, now, counts.total),
    startsAt: test.starts_at,
    endsAt: test.ends_at,
    serverNow: now,
    appName: ctx.config.appName,
  };
}
