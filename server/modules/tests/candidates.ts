/** Candidates as managed by admins: add one, bulk add, edit, delete (SPEC §3, §9). */
import type { z } from 'zod';
import type { AppContext } from '../../context';
import { tx, type Db } from '../../db';
import { audit, getAttemptRowByCandidate, getCandidateRow } from '../../db/queries';
import type { CandidateRow } from '../../db/rows';
import { randomToken } from '../../lib/crypto';
import { conflict, notFound } from '../../lib/errors';
import type { candidateInputSchema, candidatePatchSchema } from '../../../shared/schemas';
import { requireTestRow } from './tests';

export type CandidateInputBody = z.output<typeof candidateInputSchema>;
export type CandidatePatchBody = z.output<typeof candidatePatchSchema>;

/** The personal link is the candidate's only credential, so its token must not be guessable. */
const INVITE_TOKEN_BYTES = 16;

function requireCandidateRow(db: Db, candidateId: number): CandidateRow {
  const row = getCandidateRow(db, candidateId);
  if (!row) throw notFound('Candidate');
  return row;
}

/** `exceptId` is the candidate being edited, who may of course keep their own email. */
function assertEmailFree(db: Db, testId: number, email: string, exceptId: number | null): void {
  // candidates.email is COLLATE NOCASE, so this comparison ignores case like the unique constraint does.
  const taken = db.prepare('SELECT id FROM candidates WHERE test_id = ? AND email = ?').get(testId, email) as
    { id: number } | undefined;
  if (taken && taken.id !== exceptId) {
    throw conflict(`A candidate with the email ${email} already exists in this test.`);
  }
}

/** Returns an insert function that skips emails the test already has and says so by returning null. */
function candidateInserter(
  db: Db,
  testId: number,
  now: number,
): (input: CandidateInputBody) => number | null {
  const insert = db.prepare(
    `INSERT INTO candidates (test_id, name, email, roll_number, college, branch, phone, invite_token, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'invited', ?)
     ON CONFLICT (test_id, email) DO NOTHING`,
  );
  return (input) => {
    const info = insert.run(
      testId,
      input.name,
      input.email,
      input.rollNumber ?? '',
      input.college ?? '',
      input.branch ?? '',
      input.phone ?? '',
      randomToken(INVITE_TOKEN_BYTES),
      now,
    );
    return info.changes === 1 ? Number(info.lastInsertRowid) : null;
  };
}

export function createCandidate(
  ctx: AppContext,
  adminId: number,
  testId: number,
  input: CandidateInputBody,
): CandidateRow {
  const now = ctx.now();
  return tx(ctx.db, () => {
    requireTestRow(ctx.db, testId);
    assertEmailFree(ctx.db, testId, input.email, null);
    const id = candidateInserter(ctx.db, testId, now)(input)!;
    audit(ctx.db, now, adminId, 'candidate.create', 'candidate', id, { testId, email: input.email });
    return requireCandidateRow(ctx.db, id);
  });
}

/** Adds the candidates whose email is new to the test; existing ones (and repeats in the list) are left alone. */
export function bulkCreateCandidates(
  ctx: AppContext,
  adminId: number,
  testId: number,
  inputs: readonly CandidateInputBody[],
): { created: number; skippedExisting: number } {
  const now = ctx.now();
  return tx(ctx.db, () => {
    requireTestRow(ctx.db, testId);
    const insert = candidateInserter(ctx.db, testId, now);
    const created = inputs.filter((input) => insert(input) !== null).length;
    const result = { created, skippedExisting: inputs.length - created };
    audit(ctx.db, now, adminId, 'candidate.bulk_create', 'test', testId, result);
    return result;
  });
}

/** Updates the fields present in `patch`. The personal link stays the same. */
export function patchCandidate(
  ctx: AppContext,
  adminId: number,
  candidateId: number,
  patch: CandidatePatchBody,
): CandidateRow {
  const now = ctx.now();
  return tx(ctx.db, () => {
    const row = requireCandidateRow(ctx.db, candidateId);
    const fields = (Object.keys(patch) as (keyof CandidatePatchBody)[]).filter(
      (key) => patch[key] !== undefined,
    );
    if (fields.length === 0) return row;
    if (patch.email !== undefined) assertEmailFree(ctx.db, row.test_id, patch.email, row.id);
    ctx.db
      .prepare(
        `UPDATE candidates SET name = ?, email = ?, roll_number = ?, college = ?, branch = ?, phone = ?
          WHERE id = ?`,
      )
      .run(
        patch.name ?? row.name,
        patch.email ?? row.email,
        patch.rollNumber ?? row.roll_number,
        patch.college ?? row.college,
        patch.branch ?? row.branch,
        patch.phone ?? row.phone,
        candidateId,
      );
    audit(ctx.db, now, adminId, 'candidate.update', 'candidate', candidateId, {
      testId: row.test_id,
      fields,
    });
    return requireCandidateRow(ctx.db, candidateId);
  });
}

export function deleteCandidate(ctx: AppContext, adminId: number, candidateId: number): void {
  const now = ctx.now();
  tx(ctx.db, () => {
    const row = requireCandidateRow(ctx.db, candidateId);
    if (getAttemptRowByCandidate(ctx.db, candidateId)) {
      throw conflict(
        'This candidate has already started the test. Reset the attempt first, then delete the candidate.',
        'has_attempt',
      );
    }
    ctx.db.prepare('DELETE FROM candidates WHERE id = ?').run(candidateId);
    audit(ctx.db, now, adminId, 'candidate.delete', 'candidate', candidateId, {
      testId: row.test_id,
      email: row.email,
    });
  });
}
