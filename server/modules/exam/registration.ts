/** Self-registration through the share link of an open test (SPEC §3). */
import type { AppContext } from '../../context';
import { tx } from '../../db';
import {
  getAttemptRowByCandidate,
  getTestRowByShareToken,
  questionCounts,
  testSettings,
} from '../../db/queries';
import type { CandidateRow } from '../../db/rows';
import { randomToken, safeEqual } from '../../lib/crypto';
import { HttpError } from '../../lib/errors';
import { parse, type FieldIssue } from '../../lib/validate';
import { CANDIDATE_FIELD_LABELS, CANDIDATE_OPTIONAL_FIELDS } from '../../../shared/constants';
import { registerSchema } from '../../../shared/schemas';
import type { CandidateFieldSettings } from '../../../shared/types';
import { requiredAccessCode, testAvailability, unavailableError } from './availability';

/** Same entropy as the invite tokens the admin console creates (16 random bytes, URL-safe). */
const INVITE_TOKEN_BYTES = 16;

export const unknownTestLink = () =>
  new HttpError('not_found', 'This test link is not valid. Check the link you were given and try again.');

// Students type the code from a slide or a whiteboard: capitalisation and stray spaces are not what the
// code is protecting against.
const normalizeCode = (code: string) => code.trim().toLowerCase();

type OptionalFields = Record<(typeof CANDIDATE_OPTIONAL_FIELDS)[number], string>;

/**
 * Applies the test's field rules to what the form sent. A hidden field is never taken from the request
 * (null here: the caller decides what "no value" means for a new or an existing candidate).
 */
function resolveOptionalFields(
  modes: CandidateFieldSettings,
  input: Partial<OptionalFields>,
): { [K in keyof OptionalFields]: string | null } {
  const issues: FieldIssue[] = [];
  const values = {} as { [K in keyof OptionalFields]: string | null };
  for (const field of CANDIDATE_OPTIONAL_FIELDS) {
    const mode = modes[field];
    const value = input[field] ?? '';
    if (mode === 'hidden') {
      values[field] = null;
      continue;
    }
    if (mode === 'required' && value === '') {
      issues.push({ path: field, message: `${CANDIDATE_FIELD_LABELS[field]} is required` });
    }
    values[field] = value;
  }
  if (issues.length > 0) {
    const first = issues[0]!;
    throw new HttpError('validation_error', `${first.path}: ${first.message}`, { issues });
  }
  return values;
}

export interface RegistrationResult {
  inviteToken: string;
  /** False when an existing registration (without an attempt) was updated. */
  created: boolean;
}

export function registerCandidate(ctx: AppContext, shareToken: string, rawBody: unknown): RegistrationResult {
  const { db } = ctx;
  const test = getTestRowByShareToken(db, shareToken);
  if (!test) throw unknownTestLink();
  if (test.access_mode !== 'open') {
    throw new HttpError(
      'forbidden',
      'This test is by invitation only. Use the personal link you were sent; if you do not have one, ask the organisers.',
    );
  }
  // Registering ahead of the window is fine (students sign up before the test opens); it is refused only
  // when the test can no longer, or cannot yet, be taken at all.
  const questionCount = questionCounts(db, test.id).total;
  const availability = testAvailability(test, ctx.now(), questionCount);
  if (!availability.open && availability.reason !== 'not_started_yet') {
    throw unavailableError(test, availability.reason, questionCount);
  }

  const body = parse(registerSchema, rawBody);

  const accessCode = requiredAccessCode(test);
  if (accessCode !== null && !safeEqual(normalizeCode(body.accessCode ?? ''), normalizeCode(accessCode))) {
    throw new HttpError(
      'invalid_access_code',
      'The access code is not correct. Check the code you were given and try again.',
    );
  }

  const fields = resolveOptionalFields(testSettings(test).candidateFields, body);

  return tx(db, () => {
    const existing = db
      .prepare('SELECT * FROM candidates WHERE test_id = ? AND email = ?')
      .get(test.id, body.email) as CandidateRow | undefined;

    if (!existing) {
      const inviteToken = randomToken(INVITE_TOKEN_BYTES);
      db.prepare(
        `INSERT INTO candidates (test_id, name, email, roll_number, college, branch, phone, invite_token, source,
                                 created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'self', ?)`,
      ).run(
        test.id,
        body.name,
        body.email,
        fields.rollNumber ?? '',
        fields.college ?? '',
        fields.branch ?? '',
        fields.phone ?? '',
        inviteToken,
        ctx.now(),
      );
      return { inviteToken, created: true };
    }

    if (getAttemptRowByCandidate(db, existing.id)) {
      throw new HttpError(
        'already_registered',
        'This email address is already registered for this test and the test has been started. Continue in the browser you started in, or ask the invigilator for your personal link.',
      );
    }

    // A hidden field was not on the form, so whatever is stored (for example from the admin's upload)
    // stays; every field the student could see is replaced by what they typed now.
    db.prepare(
      'UPDATE candidates SET name = ?, roll_number = ?, college = ?, branch = ?, phone = ? WHERE id = ?',
    ).run(
      body.name,
      fields.rollNumber ?? existing.roll_number,
      fields.college ?? existing.college,
      fields.branch ?? existing.branch,
      fields.phone ?? existing.phone,
      existing.id,
    );
    return { inviteToken: existing.invite_token, created: false };
  });
}
