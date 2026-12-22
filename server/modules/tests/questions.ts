/** Questions of a test: create, bulk import, edit, delete and reorder (SPEC §4 "Editing after attempts exist", §5). */
import type { AppContext } from '../../context';
import { tx, type Db } from '../../db';
import { audit, getQuestion, listQuestions, testHasAttempts } from '../../db/queries';
import {
  buildQuestionConfig,
  insertQuestion,
  nextQuestionPosition,
  replaceTestCases,
  type ParsedQuestionInput,
} from '../../db/questions';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors';
import { LIMITS, type ImportMode } from '../../../shared/constants';
import type { Question, TestCaseInput } from '../../../shared/types';
import { publishBlockers, requireTestRow, touchTest } from './tests';

function requireQuestion(db: Db, questionId: number): Question {
  const question = getQuestion(db, questionId);
  if (!question) throw notFound('Question');
  return question;
}

/**
 * Attempts fix their question and option order when they start and answers refer to option ids, so the set
 * of questions, their types and their options are frozen from the first attempt on.
 */
function assertNoAttempts(db: Db, testId: number, blocked: string): void {
  if (!testHasAttempts(db, testId)) return;
  throw conflict(
    `Candidates have already started this test, so ${blocked}. Duplicate the test to make this change, or reset its attempts first.`,
    'has_attempts',
  );
}

/**
 * A published test can be started at any moment, so it has to stay complete (SPEC §4: at least one question,
 * and a test case for every coding question). Call inside the transaction, after the change: throwing rolls
 * the change back.
 */
function assertStillPublishable(db: Db, testId: number): void {
  if (requireTestRow(db, testId).status !== 'published') return;
  const blockers = publishBlockers(db, testId);
  if (blockers.length === 0) return;
  const problem =
    countQuestions(db, testId) === 0
      ? 'This is its only question, and a published test needs at least one.'
      : blockers[0]!;
  throw new HttpError(
    'not_publishable',
    `This test is published, so it has to stay ready to take. ${problem} Move the test back to draft first if you want to make this change.`,
    { blockers },
  );
}

function assertRoomFor(existing: number, added: number): void {
  if (existing + added <= LIMITS.maxQuestionsPerTest) return;
  throw conflict(
    `A test can have at most ${LIMITS.maxQuestionsPerTest} questions. This test has ${existing}, so ${added} more cannot be added.`,
  );
}

function countQuestions(db: Db, testId: number): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM questions WHERE test_id = ?').get(testId) as { n: number }).n;
}

/**
 * Drops option ids that are not options of the stored question: ids are issued by the server, and only an
 * id the question already has says "this is the same option as before".
 */
function withKnownOptionIds(input: ParsedQuestionInput, known: ReadonlySet<string>): ParsedQuestionInput {
  if (input.type !== 'mcq') return input;
  return {
    ...input,
    options: input.options.map(({ id, text }) =>
      id !== undefined && known.has(id) ? { id, text } : { text },
    ),
  };
}

const NO_OPTION_IDS: ReadonlySet<string> = new Set();

function optionIds(question: Question): ReadonlySet<string> {
  return question.type === 'mcq'
    ? new Set(question.config.options.map((option) => option.id))
    : NO_OPTION_IDS;
}

/** Stores 0..n-1 as the positions of `orderedIds`. */
function writePositions(db: Db, orderedIds: readonly number[]): void {
  const update = db.prepare('UPDATE questions SET position = ? WHERE id = ? AND position <> ?');
  orderedIds.forEach((id, position) => update.run(position, id, position));
}

function orderedQuestionIds(db: Db, testId: number): number[] {
  return db
    .prepare('SELECT id FROM questions WHERE test_id = ? ORDER BY position, id')
    .pluck()
    .all(testId) as number[];
}

export function getTestQuestions(ctx: AppContext, testId: number): Question[] {
  requireTestRow(ctx.db, testId);
  return listQuestions(ctx.db, testId);
}

/** Appends a question to the test. */
export function createQuestion(
  ctx: AppContext,
  adminId: number,
  testId: number,
  input: ParsedQuestionInput,
): Question {
  const now = ctx.now();
  return tx(ctx.db, () => {
    requireTestRow(ctx.db, testId);
    assertNoAttempts(ctx.db, testId, 'questions cannot be added');
    assertRoomFor(countQuestions(ctx.db, testId), 1);
    const position = nextQuestionPosition(ctx.db, testId);
    const id = insertQuestion(ctx.db, testId, position, withKnownOptionIds(input, NO_OPTION_IDS), now);
    assertStillPublishable(ctx.db, testId);
    touchTest(ctx.db, testId, now);
    audit(ctx.db, now, adminId, 'question.create', 'question', id, { testId, type: input.type });
    return requireQuestion(ctx.db, id);
  });
}

/** Imports questions in one transaction: either all of them are stored or the test stays as it was. */
export function bulkCreateQuestions(
  ctx: AppContext,
  adminId: number,
  testId: number,
  mode: ImportMode,
  inputs: readonly ParsedQuestionInput[],
): { created: number; questions: Question[] } {
  const now = ctx.now();
  return tx(ctx.db, () => {
    requireTestRow(ctx.db, testId);
    assertNoAttempts(ctx.db, testId, 'questions cannot be added or replaced');
    const existing = countQuestions(ctx.db, testId);
    if (mode === 'replace') ctx.db.prepare('DELETE FROM questions WHERE test_id = ?').run(testId);
    else assertRoomFor(existing, inputs.length);
    const first = nextQuestionPosition(ctx.db, testId);
    inputs.forEach((input, index) =>
      insertQuestion(ctx.db, testId, first + index, withKnownOptionIds(input, NO_OPTION_IDS), now),
    );
    assertStillPublishable(ctx.db, testId);
    touchTest(ctx.db, testId, now);
    audit(ctx.db, now, adminId, 'question.bulk_create', 'test', testId, {
      mode,
      created: inputs.length,
      removed: mode === 'replace' ? existing : 0,
    });
    return { created: inputs.length, questions: listQuestions(ctx.db, testId) };
  });
}

/** With attempts present, an edit must keep the question's type and exactly its set of MCQ options. */
function assertSameStructure(stored: Question, input: ParsedQuestionInput): void {
  const reset = 'Duplicate the test to make this change, or reset its attempts first.';
  if (input.type !== stored.type) {
    throw conflict(
      `Candidates have already started this test, so the type of a question cannot be changed. ${reset}`,
      'has_attempts',
    );
  }
  if (input.type !== 'mcq') return;
  const known = optionIds(stored);
  const kept = new Set(input.options.map((option) => option.id));
  const sameOptions =
    input.options.length === known.size && kept.size === known.size && [...known].every((id) => kept.has(id));
  if (!sameOptions) {
    throw conflict(
      `Candidates have already started this test, so options cannot be added or removed. You can still edit their text and which ones are correct. ${reset}`,
      'has_attempts',
    );
  }
}

function sameTestCases(stored: Question, testCases: readonly TestCaseInput[]): boolean {
  const current = stored.type === 'coding' ? stored.testCases : [];
  return (
    current.length === testCases.length &&
    current.every((testCase, index) => {
      const next = testCases[index]!;
      return (
        testCase.input === next.input &&
        testCase.expectedOutput === next.expectedOutput &&
        testCase.isSample === next.isSample &&
        testCase.weight === (next.weight ?? 1)
      );
    })
  );
}

/** Replaces the content of a question. Its position, and the ids of the MCQ options it keeps, do not change. */
export function updateQuestion(
  ctx: AppContext,
  adminId: number,
  questionId: number,
  input: ParsedQuestionInput,
): Question {
  const now = ctx.now();
  return tx(ctx.db, () => {
    const stored = requireQuestion(ctx.db, questionId);
    if (testHasAttempts(ctx.db, stored.testId)) assertSameStructure(stored, input);
    const config = buildQuestionConfig(withKnownOptionIds(input, optionIds(stored)));
    ctx.db
      .prepare(
        `UPDATE questions SET type = ?, section = ?, title = ?, body = ?, marks = ?, negative_marks = ?,
                              difficulty = ?, config = ?, explanation = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        input.type,
        input.section ?? '',
        input.title ?? '',
        input.body,
        input.marks,
        input.type === 'mcq' ? (input.negativeMarks ?? 0) : 0,
        input.difficulty ?? null,
        JSON.stringify(config),
        input.explanation ?? '',
        now,
        questionId,
      );
    // Also for other types: a question that stops being a coding question must not keep its test cases.
    const testCases = input.type === 'coding' ? input.testCases : [];
    // Stored grading results refer to test cases by id, so correcting a typo in the statement must not
    // give unchanged test cases new ids.
    if (!sameTestCases(stored, testCases)) replaceTestCases(ctx.db, questionId, testCases);
    assertStillPublishable(ctx.db, stored.testId);
    touchTest(ctx.db, stored.testId, now);
    audit(ctx.db, now, adminId, 'question.update', 'question', questionId, {
      testId: stored.testId,
      type: input.type,
    });
    return requireQuestion(ctx.db, questionId);
  });
}

export function deleteQuestion(ctx: AppContext, adminId: number, questionId: number): void {
  const now = ctx.now();
  tx(ctx.db, () => {
    const { testId, type, title } = requireQuestion(ctx.db, questionId);
    assertNoAttempts(ctx.db, testId, 'questions cannot be deleted');
    ctx.db.prepare('DELETE FROM questions WHERE id = ?').run(questionId);
    assertStillPublishable(ctx.db, testId);
    writePositions(ctx.db, orderedQuestionIds(ctx.db, testId));
    touchTest(ctx.db, testId, now);
    audit(ctx.db, now, adminId, 'question.delete', 'question', questionId, { testId, type, title });
  });
}

/** Attempts keep the order they started with, so reordering is allowed at any time. */
export function reorderQuestions(
  ctx: AppContext,
  adminId: number,
  testId: number,
  orderedIds: readonly number[],
): Question[] {
  const now = ctx.now();
  return tx(ctx.db, () => {
    requireTestRow(ctx.db, testId);
    const current = orderedQuestionIds(ctx.db, testId);
    const requested = new Set(orderedIds);
    const isPermutation =
      orderedIds.length === current.length &&
      requested.size === current.length &&
      current.every((id) => requested.has(id));
    if (!isPermutation) {
      throw badRequest(
        'The new order must list every question of the test exactly once. Reload the questions and try again.',
      );
    }
    writePositions(ctx.db, orderedIds);
    touchTest(ctx.db, testId, now);
    audit(ctx.db, now, adminId, 'question.reorder', 'test', testId, { questions: orderedIds.length });
    return listQuestions(ctx.db, testId);
  });
}
