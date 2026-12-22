/**
 * Tests: dashboard summaries, the admin detail view, create / patch / delete, status changes and
 * duplication (SPEC §4).
 */
import type { z } from 'zod';
import type { AppContext } from '../../context';
import { tx, type Db } from '../../db';
import { audit, getTestRow, listQuestions, testHasAttempts, testSettings } from '../../db/queries';
import { insertQuestion, type ParsedQuestionInput } from '../../db/questions';
import type { TestRow } from '../../db/rows';
import { randomToken } from '../../lib/crypto';
import { conflict, HttpError, notFound } from '../../lib/errors';
import { parse } from '../../lib/validate';
import {
  LIMITS,
  type AccessMode,
  type AttemptStatus,
  type QuestionType,
  type TestStatus,
} from '../../../shared/constants';
import { withDefaultSettings } from '../../../shared/defaults';
import { testPatchSchema, type testInputSchema } from '../../../shared/schemas';
import { round2 } from '../../../shared/scoring';
import type { Question, QuestionCounts, TestDetail, TestSettings, TestSummary } from '../../../shared/types';

export type TestInputBody = z.output<typeof testInputSchema>;
export type TestPatchBody = z.output<typeof testPatchSchema>;

/** The share link is the only thing protecting an open test from strangers, so it must not be guessable. */
const SHARE_TOKEN_BYTES = 16;

// ───────────────────────────── lookups shared with questions.ts / candidates.ts ─────────────────────────────

export function requireTestRow(db: Db, testId: number): TestRow {
  const row = getTestRow(db, testId);
  if (!row) throw notFound('Test');
  return row;
}

/**
 * A test's updatedAt also covers its questions: the dashboard shows it as "last edited", and importing or
 * editing questions is editing the test.
 */
export function touchTest(db: Db, testId: number, now: number): void {
  db.prepare('UPDATE tests SET updated_at = ? WHERE id = ?').run(now, testId);
}

// ───────────────────────────── summaries and detail ─────────────────────────────

interface TestCounts {
  questions: QuestionCounts;
  marks: number;
  candidates: number;
  inProgress: number;
  submitted: number;
}

const emptyCounts = (): TestCounts => ({
  questions: { mcq: 0, subjective: 0, coding: 0, total: 0 },
  marks: 0,
  candidates: 0,
  inProgress: 0,
  submitted: 0,
});

/**
 * Question, candidate and attempt counts of the given tests from three grouped queries, however many
 * tests are asked for (the dashboard must not run a query per test). Tests without any rows are absent
 * from the map.
 */
function countsByTest(db: Db, testIds: readonly number[]): Map<number, TestCounts> {
  const ids = JSON.stringify(testIds);
  const byTest = new Map<number, TestCounts>();
  const countsOf = (testId: number): TestCounts => {
    let counts = byTest.get(testId);
    if (!counts) {
      counts = emptyCounts();
      byTest.set(testId, counts);
    }
    return counts;
  };

  const questionRows = db
    .prepare(
      `SELECT test_id, type, COUNT(*) AS n, COALESCE(SUM(marks), 0) AS marks
         FROM questions WHERE test_id IN (SELECT value FROM json_each(?))
        GROUP BY test_id, type`,
    )
    .all(ids) as { test_id: number; type: QuestionType; n: number; marks: number }[];
  for (const row of questionRows) {
    const counts = countsOf(row.test_id);
    counts.questions[row.type] = row.n;
    counts.questions.total += row.n;
    counts.marks += row.marks;
  }

  const candidateRows = db
    .prepare(
      `SELECT test_id, COUNT(*) AS n
         FROM candidates WHERE test_id IN (SELECT value FROM json_each(?))
        GROUP BY test_id`,
    )
    .all(ids) as { test_id: number; n: number }[];
  for (const row of candidateRows) countsOf(row.test_id).candidates = row.n;

  const attemptRows = db
    .prepare(
      `SELECT test_id, status, COUNT(*) AS n
         FROM attempts WHERE test_id IN (SELECT value FROM json_each(?))
        GROUP BY test_id, status`,
    )
    .all(ids) as { test_id: number; status: AttemptStatus; n: number }[];
  for (const row of attemptRows) {
    const counts = countsOf(row.test_id);
    if (row.status === 'submitted') counts.submitted = row.n;
    else counts.inProgress = row.n;
  }

  return byTest;
}

type TestSummaryRow = Pick<
  TestRow,
  | 'id'
  | 'title'
  | 'status'
  | 'access_mode'
  | 'duration_minutes'
  | 'starts_at'
  | 'ends_at'
  | 'created_at'
  | 'updated_at'
>;

function toTestSummary(row: TestSummaryRow, counts: TestCounts): TestSummary {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    accessMode: row.access_mode,
    durationMinutes: row.duration_minutes,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    questionCounts: { ...counts.questions },
    totalMarks: round2(counts.marks),
    candidateCount: counts.candidates,
    startedCount: counts.inProgress + counts.submitted,
    inProgressCount: counts.inProgress,
    submittedCount: counts.submitted,
  };
}

/** Every test for the dashboard, newest first. */
export function listTestSummaries(ctx: AppContext): TestSummary[] {
  const rows = ctx.db
    .prepare(
      `SELECT id, title, status, access_mode, duration_minutes, starts_at, ends_at, created_at, updated_at
         FROM tests ORDER BY created_at DESC, id DESC`,
    )
    .all() as TestSummaryRow[];
  const counts = countsByTest(
    ctx.db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toTestSummary(row, counts.get(row.id) ?? emptyCounts()));
}

/**
 * What stops the test from being published, one sentence per problem (SPEC §4: at least one question, and
 * every coding question needs a test case — without one it could not be graded). Empty = publishable.
 */
export function publishBlockers(db: Db, testId: number): string[] {
  const { n: questionCount } = db
    .prepare('SELECT COUNT(*) AS n FROM questions WHERE test_id = ?')
    .get(testId) as {
    n: number;
  };
  if (questionCount === 0) return ['The test has no questions yet. Add at least one question.'];
  // `number` is the question's place in the list the admin sees (1-based), which is not the stored
  // position when positions have gaps.
  const untestable = db
    .prepare(
      `SELECT numbered.number, numbered.title
         FROM (SELECT id, type, title, ROW_NUMBER() OVER (ORDER BY position, id) AS number
                 FROM questions WHERE test_id = ?) AS numbered
        WHERE numbered.type = 'coding'
          AND NOT EXISTS (SELECT 1 FROM test_cases tc WHERE tc.question_id = numbered.id)
        ORDER BY numbered.number`,
    )
    .all(testId) as { number: number; title: string }[];
  return untestable.map(({ number, title }) => {
    const name = title ? `Question ${number} ("${title}")` : `Question ${number}`;
    return `${name} is a coding question without test cases. Add at least one test case.`;
  });
}

/** Full admin view of a test, or undefined when it does not exist. `origin` is used for shareUrl. */
export function loadTestDetail(ctx: AppContext, testId: number, origin: string): TestDetail | undefined {
  const row = getTestRow(ctx.db, testId);
  if (!row) return undefined;
  const summary = toTestSummary(row, countsByTest(ctx.db, [testId]).get(testId) ?? emptyCounts());
  return {
    ...summary,
    description: row.description,
    instructions: row.instructions,
    shareToken: row.share_token,
    shareUrl: `${origin}/t/${row.share_token}`,
    accessCode: row.access_code,
    passPercent: row.pass_percent,
    settings: testSettings(row),
    hasAttempts: summary.startedCount > 0,
    publishBlockers: publishBlockers(ctx.db, testId),
  };
}

// ───────────────────────────── create / patch / delete ─────────────────────────────

interface NewTest {
  title: string;
  description: string;
  instructions: string;
  durationMinutes: number;
  accessMode: AccessMode;
  accessCode: string | null;
  startsAt: number | null;
  endsAt: number | null;
  passPercent: number | null;
  settings: TestSettings;
}

/** Inserts a draft with a fresh share token. Call inside a transaction. */
function insertDraft(db: Db, test: NewTest, adminId: number, now: number): number {
  const info = db
    .prepare(
      `INSERT INTO tests (title, description, instructions, duration_minutes, status, access_mode, share_token,
                          access_code, starts_at, ends_at, pass_percent, settings, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      test.title,
      test.description,
      test.instructions,
      test.durationMinutes,
      test.accessMode,
      randomToken(SHARE_TOKEN_BYTES),
      test.accessCode,
      test.startsAt,
      test.endsAt,
      test.passPercent,
      JSON.stringify(test.settings),
      adminId,
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

/** Creates a draft test and returns its id. */
export function createTest(ctx: AppContext, adminId: number, input: TestInputBody): number {
  const now = ctx.now();
  return tx(ctx.db, () => {
    const id = insertDraft(
      ctx.db,
      {
        title: input.title,
        description: input.description ?? '',
        instructions: input.instructions ?? '',
        durationMinutes: input.durationMinutes,
        accessMode: input.accessMode ?? 'open',
        // The schema has already trimmed the code and turned an empty one into null.
        accessCode: input.accessCode ?? null,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        passPercent: input.passPercent ?? null,
        settings: withDefaultSettings(input.settings),
      },
      adminId,
      now,
    );
    audit(ctx.db, now, adminId, 'test.create', 'test', id, { title: input.title });
    return id;
  });
}

/**
 * Updates the fields present in `patch` (null clears a nullable field; `settings` replaces the whole
 * object). A patch without any field changes nothing — not even updatedAt.
 */
export function patchTest(ctx: AppContext, adminId: number, testId: number, patch: TestPatchBody): void {
  const now = ctx.now();
  tx(ctx.db, () => {
    const row = requireTestRow(ctx.db, testId);
    const fields = (Object.keys(patch) as (keyof TestPatchBody)[]).filter((key) => patch[key] !== undefined);
    if (fields.length === 0) return;

    const startsAt = patch.startsAt !== undefined ? patch.startsAt : row.starts_at;
    const endsAt = patch.endsAt !== undefined ? patch.endsAt : row.ends_at;
    if (patch.startsAt !== undefined || patch.endsAt !== undefined) {
      // The schema can only compare the two ends when both are in the body. Moving one end must also be
      // checked against the stored other end, so the same rule runs again on the merged window (and
      // fails with the same validation error).
      parse(testPatchSchema, { startsAt, endsAt });
    }

    ctx.db
      .prepare(
        `UPDATE tests SET title = ?, description = ?, instructions = ?, duration_minutes = ?, access_mode = ?,
                          access_code = ?, starts_at = ?, ends_at = ?, pass_percent = ?, settings = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        patch.title ?? row.title,
        patch.description ?? row.description,
        patch.instructions ?? row.instructions,
        patch.durationMinutes ?? row.duration_minutes,
        patch.accessMode ?? row.access_mode,
        patch.accessCode !== undefined ? patch.accessCode : row.access_code,
        startsAt,
        endsAt,
        patch.passPercent !== undefined ? patch.passPercent : row.pass_percent,
        patch.settings !== undefined ? JSON.stringify(withDefaultSettings(patch.settings)) : row.settings,
        now,
        testId,
      );
    // Field names only: the access code itself does not belong in the audit log.
    audit(ctx.db, now, adminId, 'test.update', 'test', testId, { fields });
  });
}

/** Deletes the test and, through the foreign keys, its questions, candidates, attempts, answers and events. */
export function deleteTest(ctx: AppContext, adminId: number, testId: number): void {
  const now = ctx.now();
  tx(ctx.db, () => {
    const row = requireTestRow(ctx.db, testId);
    const counts = countsByTest(ctx.db, [testId]).get(testId) ?? emptyCounts();
    ctx.db.prepare('DELETE FROM tests WHERE id = ?').run(testId);
    // The rows are gone after this, so the log keeps what was deleted.
    audit(ctx.db, now, adminId, 'test.delete', 'test', testId, {
      title: row.title,
      status: row.status,
      questions: counts.questions.total,
      candidates: counts.candidates,
      attempts: counts.inProgress + counts.submitted,
    });
  });
}

// ───────────────────────────── status ─────────────────────────────

/**
 * draft → published → closed → published. Publishing needs a publishable test; going back to draft is
 * only possible while nobody has started; a draft cannot be closed. Asking for the current status is a
 * no-op.
 */
export function setTestStatus(ctx: AppContext, adminId: number, testId: number, next: TestStatus): void {
  const now = ctx.now();
  tx(ctx.db, () => {
    const row = requireTestRow(ctx.db, testId);
    if (row.status === next) return;
    switch (next) {
      case 'published': {
        const blockers = publishBlockers(ctx.db, testId);
        if (blockers.length > 0) {
          const more = blockers.length > 1 ? ` (and ${blockers.length - 1} more to fix)` : '';
          throw new HttpError('not_publishable', `This test cannot be published yet. ${blockers[0]}${more}`, {
            blockers,
          });
        }
        break;
      }
      case 'closed':
        if (row.status === 'draft') throw conflict('A draft test cannot be closed. Publish it first.');
        break;
      case 'draft':
        if (testHasAttempts(ctx.db, testId)) {
          throw conflict(
            'Candidates have already started this test, so it cannot go back to draft. Close it instead, or reset its attempts first.',
            'has_attempts',
          );
        }
        break;
    }
    ctx.db.prepare('UPDATE tests SET status = ?, updated_at = ? WHERE id = ?').run(next, now, testId);
    audit(ctx.db, now, adminId, 'test.status', 'test', testId, { from: row.status, to: next });
  });
}

// ───────────────────────────── duplicate ─────────────────────────────

/** Cuts `text` to `max` UTF-16 units (what the schema limits count) without leaving half a surrogate pair. */
function cutTo(text: string, max: number): string {
  if (text.length <= max) return text;
  const lastKept = text.charCodeAt(max - 1);
  const splitsPair = lastKept >= 0xd800 && lastKept <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max).trimEnd();
}

/** A stored question as the input that recreates it, so copies go through the same insert as new questions. */
function toQuestionInput(question: Question): ParsedQuestionInput {
  const common = {
    section: question.section,
    title: question.title,
    body: question.body,
    marks: question.marks,
    difficulty: question.difficulty,
    explanation: question.explanation,
  };
  switch (question.type) {
    case 'mcq': {
      const indexById = new Map(question.config.options.map((option, index) => [option.id, index]));
      return {
        ...common,
        type: 'mcq',
        negativeMarks: question.negativeMarks,
        // Option ids are only unique within a question, so the copy can keep them.
        options: question.config.options.map((option) => ({ id: option.id, text: option.text })),
        correctOptionIndexes: question.config.correctOptionIds.flatMap((id) => indexById.get(id) ?? []),
        multiSelect: question.config.multiSelect,
      };
    }
    case 'subjective':
      return {
        ...common,
        type: 'subjective',
        maxWords: question.config.maxWords,
        modelAnswer: question.config.modelAnswer,
      };
    case 'coding':
      return {
        ...common,
        type: 'coding',
        starterCode: question.config.starterCode,
        referenceSolution: question.config.referenceSolution,
        timeLimitMs: question.config.timeLimitMs,
        testCases: question.testCases.map((testCase) => ({
          input: testCase.input,
          expectedOutput: testCase.expectedOutput,
          isSample: testCase.isSample,
          weight: testCase.weight,
        })),
      };
  }
}

/**
 * Copies a test as a new draft with all its questions and test cases; returns the new id. The copy gets
 * its own share token, and neither candidates nor the window come along: it is meant for another round.
 */
export function duplicateTest(ctx: AppContext, adminId: number, testId: number): number {
  const now = ctx.now();
  return tx(ctx.db, () => {
    const source = requireTestRow(ctx.db, testId);
    const id = insertDraft(
      ctx.db,
      {
        title: cutTo(`Copy of ${source.title}`, LIMITS.titleMaxChars),
        description: source.description,
        instructions: source.instructions,
        durationMinutes: source.duration_minutes,
        accessMode: source.access_mode,
        accessCode: source.access_code,
        startsAt: null,
        endsAt: null,
        passPercent: source.pass_percent,
        settings: testSettings(source),
      },
      adminId,
      now,
    );
    const questions = listQuestions(ctx.db, testId);
    questions.forEach((question, index) => insertQuestion(ctx.db, id, index, toQuestionInput(question), now));
    audit(ctx.db, now, adminId, 'test.duplicate', 'test', id, {
      sourceTestId: testId,
      questions: questions.length,
    });
    return id;
  });
}
