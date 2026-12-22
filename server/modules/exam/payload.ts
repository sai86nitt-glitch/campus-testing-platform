/**
 * The exam as one candidate sees it. Everything here is built field by field from the Exam* types:
 * correct options, hidden test cases, reference solutions, model answers, explanations and scores must
 * never reach the browser (SPEC §11).
 */
import type { AppContext } from '../../context';
import { parseJson, type Db } from '../../db';
import { answerResponse, listAnswerRows, testSettings, toQuestion } from '../../db/queries';
import type { AttemptRow, CandidateRow, QuestionRow, TestRow } from '../../db/rows';
import type {
  AnswerResponse,
  ExamAnswerState,
  ExamCodingQuestion,
  ExamPayload,
  ExamQuestion,
  Question,
} from '../../../shared/types';
import { publicProctoring } from './availability';

/**
 * The questions of a test in canonical order, without test cases: hidden cases are never loaded on a
 * candidate route, and the sample cases are fetched separately by `sampleCasesByQuestion`.
 */
export function listTestQuestions(db: Db, testId: number): Question[] {
  const rows = db
    .prepare('SELECT * FROM questions WHERE test_id = ? ORDER BY position, id')
    .all(testId) as QuestionRow[];
  return rows.map((row) => toQuestion(row));
}

type SampleCase = ExamCodingQuestion['sampleCases'][number];

function sampleCasesByQuestion(db: Db, testId: number): Map<number, SampleCase[]> {
  const rows = db
    .prepare(
      `SELECT tc.question_id, tc.input, tc.expected_output
         FROM test_cases tc JOIN questions q ON q.id = tc.question_id
        WHERE q.test_id = ? AND tc.is_sample = 1
        ORDER BY tc.question_id, tc.position, tc.id`,
    )
    .all(testId) as { question_id: number; input: string; expected_output: string }[];
  const byQuestion = new Map<number, SampleCase[]>();
  for (const row of rows) {
    const sample = { input: row.input, expectedOutput: row.expected_output };
    const list = byQuestion.get(row.question_id);
    if (list) list.push(sample);
    else byQuestion.set(row.question_id, [sample]);
  }
  return byQuestion;
}

/**
 * `items` arranged in a stored order. The order was fixed when the attempt started and the test may have
 * been edited since: keys that no longer exist are skipped, and items the order does not mention are
 * appended in their canonical order so nothing a candidate must answer can disappear.
 */
export function applyStoredOrder<K, T>(items: readonly T[], keyOf: (item: T) => K, order: readonly K[]): T[] {
  const byKey = new Map(items.map((item) => [keyOf(item), item] as const));
  const placed = new Set<K>();
  const out: T[] = [];
  for (const key of order) {
    const item = byKey.get(key);
    if (item === undefined || placed.has(key)) continue;
    placed.add(key);
    out.push(item);
  }
  for (const item of items) if (!placed.has(keyOf(item))) out.push(item);
  return out;
}

function storedQuestionOrder(attempt: Pick<AttemptRow, 'question_order'>): number[] {
  const value = parseJson<unknown>(attempt.question_order, []);
  return Array.isArray(value) ? value.filter((id): id is number => typeof id === 'number') : [];
}

function storedOptionOrder(attempt: Pick<AttemptRow, 'option_order'>): Map<number, string[]> {
  const value = parseJson<unknown>(attempt.option_order, {});
  const orders = new Map<number, string[]>();
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return orders;
  for (const [questionId, ids] of Object.entries(value)) {
    if (Array.isArray(ids)) {
      orders.set(
        Number(questionId),
        ids.filter((id): id is string => typeof id === 'string'),
      );
    }
  }
  return orders;
}

function toExamQuestion(
  question: Question,
  optionOrder: readonly string[],
  sampleCases: SampleCase[],
): ExamQuestion {
  const base = {
    id: question.id,
    section: question.section,
    title: question.title,
    body: question.body,
    marks: question.marks,
  };
  switch (question.type) {
    case 'mcq':
      return {
        ...base,
        type: 'mcq',
        negativeMarks: question.negativeMarks,
        options: applyStoredOrder(question.config.options, (option) => option.id, optionOrder).map(
          (option) => ({ id: option.id, text: option.text }),
        ),
        multiSelect: question.config.multiSelect,
      };
    case 'subjective':
      return { ...base, type: 'subjective', maxWords: question.config.maxWords };
    case 'coding':
      return {
        ...base,
        type: 'coding',
        starterCode: question.config.starterCode,
        timeLimitMs: question.config.timeLimitMs,
        sampleCases,
      };
  }
}

function examQuestions(db: Db, attempt: AttemptRow): ExamQuestion[] {
  const questions = listTestQuestions(db, attempt.test_id);
  const samples = sampleCasesByQuestion(db, attempt.test_id);
  const optionOrders = storedOptionOrder(attempt);
  return applyStoredOrder(questions, (question) => question.id, storedQuestionOrder(attempt)).map(
    (question) =>
      toExamQuestion(question, optionOrders.get(question.id) ?? [], samples.get(question.id) ?? []),
  );
}

/**
 * The candidate's own stored response, rebuilt key by key. A response of another type than the question
 * cannot be shown in that question's editor (and is scored as blank), so it is reported as no response.
 */
function ownResponse(stored: AnswerResponse | null, type: ExamQuestion['type']): AnswerResponse | null {
  if (!stored || stored.type !== type) return null;
  switch (stored.type) {
    case 'mcq': {
      const ids: unknown = stored.selectedOptionIds;
      return {
        type: 'mcq',
        selectedOptionIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [],
      };
    }
    case 'subjective':
      return { type: 'subjective', text: typeof stored.text === 'string' ? stored.text : '' };
    case 'coding':
      return { type: 'coding', code: typeof stored.code === 'string' ? stored.code : '' };
  }
}

function answerStates(
  db: Db,
  attemptId: number,
  questions: readonly ExamQuestion[],
): Record<number, ExamAnswerState> {
  const rows = new Map(listAnswerRows(db, attemptId).map((row) => [row.question_id, row] as const));
  const states: Record<number, ExamAnswerState> = {};
  for (const question of questions) {
    const row = rows.get(question.id);
    states[question.id] = {
      response: ownResponse(row ? answerResponse(row) : null, question.type),
      flagged: row?.flagged === 1,
      visited: row?.visited === 1,
      seq: row?.client_seq ?? 0,
      timeSpentMs: row?.time_spent_ms ?? 0,
    };
  }
  return states;
}

export function buildExamPayload(
  ctx: AppContext,
  attempt: AttemptRow,
  test: TestRow,
  candidate: Pick<CandidateRow, 'name' | 'email'>,
): ExamPayload {
  const now = ctx.now();
  const proctoring = publicProctoring(testSettings(test).proctoring);
  // Once submitted there is nothing left to show or edit: the page only needs to know that it is over.
  const inProgress = attempt.status === 'in_progress';
  const questions = inProgress ? examQuestions(ctx.db, attempt) : [];
  return {
    attemptId: attempt.id,
    status: attempt.status,
    submitReason: attempt.submit_reason,
    candidate: { name: candidate.name, email: candidate.email },
    test: {
      title: test.title,
      instructions: test.instructions,
      durationMinutes: test.duration_minutes,
      proctoring,
    },
    questions,
    answers: inProgress ? answerStates(ctx.db, attempt.id, questions) : {},
    startedAt: attempt.started_at,
    deadlineAt: attempt.deadline_at,
    serverNow: now,
    remainingMs: inProgress ? Math.max(0, attempt.deadline_at - now) : 0,
    violationCount: attempt.violation_count,
    maxViolations: proctoring.maxViolations,
    appName: ctx.config.appName,
  };
}
