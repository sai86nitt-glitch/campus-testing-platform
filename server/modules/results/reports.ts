/** Read side of the results module: results table, candidate reports and the input of the Excel report. */
import type { AppContext } from '../../context';
import { parseJson, type Db } from '../../db';
import {
  answerGradingDetail,
  getCandidateRow,
  getTestRow,
  listQuestions,
  testSettings,
  toCandidate,
  toProctorEvent,
} from '../../db/queries';
import type { AnswerRow, AttemptRow, CandidateRow, ProctorEventRow, TestRow } from '../../db/rows';
import { notFound } from '../../lib/errors';
import { isAnswered, round2 } from '../../../shared/scoring';
import type {
  AnswerReview,
  AttemptReport,
  AttemptSummary,
  ClientInfo,
  ProctorEvent,
  Question,
  ResultRow,
  ResultsResponse,
  ResultsStats,
  TestDetail,
} from '../../../shared/types';
import { loadTestDetail } from '../tests';
import { finalizeOverdueAttempts, requireCurrentAttempt } from './overdue';
import type { ReportInput } from './report';
import { responseFor, summarizeAttempts } from './summary';

// ───────────────────────────── results table ─────────────────────────────

/** Numeric so that "Student 2" comes before "Student 10"; the same order as in the Excel report. */
const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

interface TestResults {
  test: TestDetail;
  testRow: TestRow;
  candidates: CandidateRow[];
  attempts: AttemptRow[];
  summaries: Map<number, AttemptSummary>;
  rows: ResultRow[];
}

function loadTestResults(ctx: AppContext, testId: number, origin: string): TestResults {
  const testRow = getTestRow(ctx.db, testId);
  if (!testRow) throw notFound('Test');
  finalizeOverdueAttempts(ctx, testId);
  const test = loadTestDetail(ctx, testId, origin);
  if (!test) throw notFound('Test');

  const attempts = ctx.db
    .prepare('SELECT * FROM attempts WHERE test_id = ? ORDER BY id')
    .all(testId) as AttemptRow[];
  const summaries = summarizeAttempts(ctx, testRow, attempts);
  const attemptIds = new Map(attempts.map((attempt) => [attempt.candidate_id, attempt.id]));
  const candidates = ctx.db
    .prepare('SELECT * FROM candidates WHERE test_id = ?')
    .all(testId) as CandidateRow[];
  candidates.sort((a, b) => byName.compare(a.name, b.name) || a.id - b.id);
  const rows = candidates.map<ResultRow>((candidate) => {
    const attemptId = attemptIds.get(candidate.id);
    return {
      candidate: toCandidate(candidate, origin),
      attempt: attemptId === undefined ? null : (summaries.get(attemptId) ?? null),
    };
  });
  return { test, testRow, candidates, attempts, summaries, rows };
}

export function computeStats(rows: readonly ResultRow[], passPercent: number | null): ResultsStats {
  const attempts = rows.flatMap((row) => row.attempt ?? []);
  const submitted = attempts.filter((attempt) => attempt.status === 'submitted');
  const percents = submitted.flatMap((attempt) => attempt.percent ?? []);
  return {
    registered: rows.length,
    notStarted: rows.length - attempts.length,
    inProgress: attempts.length - submitted.length,
    submitted: submitted.length,
    averagePercent:
      percents.length > 0 ? round2(percents.reduce((sum, p) => sum + p, 0) / percents.length) : null,
    highestPercent: percents.length > 0 ? round2(percents.reduce((max, p) => Math.max(max, p))) : null,
    passed: passPercent == null ? null : attempts.filter((attempt) => attempt.passed === true).length,
    flagged: attempts.filter((attempt) => attempt.integrity === 'suspicious').length,
    needsReview: submitted.filter((attempt) => attempt.gradingStatus === 'needs_review').length,
    gradingPending: submitted.filter((attempt) => attempt.gradingStatus === 'pending').length,
  };
}

export function loadResults(ctx: AppContext, testId: number, origin: string): ResultsResponse {
  const { test, rows } = loadTestResults(ctx, testId, origin);
  return { test, rows, stats: computeStats(rows, test.passPercent), serverNow: ctx.now() };
}

// ───────────────────────────── answers ─────────────────────────────

/**
 * An attempt in progress only has rows for the questions the candidate touched. The report needs a real
 * answerId for every question, so the missing rows are created (empty, as a submission would do).
 */
function ensureAnswerRows(db: Db, attemptIds: readonly number[]): void {
  db.prepare(
    `INSERT OR IGNORE INTO answers (attempt_id, question_id)
     SELECT t.id, q.id FROM attempts t JOIN questions q ON q.test_id = t.test_id
      WHERE t.id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM answers a WHERE a.attempt_id = t.id AND a.question_id = q.id)`,
  ).run(JSON.stringify(attemptIds));
}

interface ReviewRow extends AnswerRow {
  graded_by_name: string | null;
  has_open_job: number;
}

function toAnswerReview(row: ReviewRow, question: Question): AnswerReview {
  const response = responseFor(row, question.type);
  return {
    answerId: row.id,
    question,
    response,
    answered: isAnswered(response, question.type === 'coding' ? question.config.starterCode : undefined),
    score: row.score,
    maxScore: question.marks,
    autoScore: row.auto_score,
    isManual: row.manual_score !== null,
    graderComment: row.grader_comment,
    gradedByName: row.graded_by_name,
    gradedAt: row.graded_at,
    timeSpentMs: row.time_spent_ms,
    flagged: row.flagged === 1,
    visited: row.visited === 1,
    grading: answerGradingDetail(row),
    gradingPending: row.has_open_job === 1,
  };
}

const REVIEW_SELECT = `
  SELECT a.*, g.name AS graded_by_name,
         EXISTS (SELECT 1 FROM grading_jobs j
                  WHERE j.answer_id = a.id AND j.status IN ('queued', 'running')) AS has_open_job
    FROM answers a LEFT JOIN admins g ON g.id = a.graded_by`;

export function loadAnswerReview(db: Db, answerId: number, question: Question): AnswerReview {
  const row = db.prepare(`${REVIEW_SELECT} WHERE a.id = ?`).get(answerId) as ReviewRow;
  return toAnswerReview(row, question);
}

/** Per attempt, the reviews in the order of `questions`. */
function loadAnswerReviews(
  db: Db,
  attemptIds: readonly number[],
  questions: readonly Question[],
): Map<number, AnswerReview[]> {
  const rows = db
    .prepare(`${REVIEW_SELECT} WHERE a.attempt_id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(attemptIds)) as ReviewRow[];
  const rowsByAttempt = new Map<number, Map<number, ReviewRow>>();
  for (const row of rows) {
    const answers = rowsByAttempt.get(row.attempt_id);
    if (answers) answers.set(row.question_id, row);
    else rowsByAttempt.set(row.attempt_id, new Map([[row.question_id, row]]));
  }
  return new Map(
    attemptIds.map((attemptId) => {
      const answers = rowsByAttempt.get(attemptId);
      return [
        attemptId,
        questions.flatMap((question) => {
          const row = answers?.get(question.id);
          return row ? toAnswerReview(row, question) : [];
        }),
      ];
    }),
  );
}

// ───────────────────────────── candidate reports ─────────────────────────────

function loadEvents(db: Db, attemptIds: readonly number[]): Map<number, ProctorEvent[]> {
  const rows = db
    .prepare(
      `SELECT * FROM proctor_events WHERE attempt_id IN (SELECT value FROM json_each(?))
        ORDER BY attempt_id, occurred_at, id`,
    )
    .all(JSON.stringify(attemptIds)) as ProctorEventRow[];
  const byAttempt = new Map<number, ProctorEvent[]>();
  for (const row of rows) {
    const events = byAttempt.get(row.attempt_id);
    if (events) events.push(toProctorEvent(row));
    else byAttempt.set(row.attempt_id, [toProctorEvent(row)]);
  }
  return byAttempt;
}

interface ReportSource {
  testRow: TestRow;
  questions: Question[];
  candidates: Map<number, CandidateRow>;
  attempts: AttemptRow[];
  summaries: Map<number, AttemptSummary>;
  origin: string;
}

function buildAttemptReports(ctx: AppContext, source: ReportSource): AttemptReport[] {
  const { testRow, questions, candidates, attempts, summaries, origin } = source;
  const attemptIds = attempts.map((attempt) => attempt.id);
  ensureAnswerRows(ctx.db, attemptIds);
  const answers = loadAnswerReviews(ctx.db, attemptIds, questions);
  const events = loadEvents(ctx.db, attemptIds);
  const serverNow = ctx.now();
  const test: AttemptReport['test'] = {
    id: testRow.id,
    title: testRow.title,
    durationMinutes: testRow.duration_minutes,
    passPercent: testRow.pass_percent,
    settings: testSettings(testRow),
  };
  return attempts.map((attempt) => ({
    test,
    candidate: toCandidate(candidates.get(attempt.candidate_id)!, origin),
    attempt: {
      ...summaries.get(attempt.id)!,
      userAgent: attempt.user_agent,
      clientInfo: parseJson<ClientInfo | null>(attempt.client_info, null),
      extraTimeMs: attempt.extra_time_ms,
    },
    answers: answers.get(attempt.id) ?? [],
    events: events.get(attempt.id) ?? [],
    serverNow,
  }));
}

export function loadAttemptReport(ctx: AppContext, attemptId: number, origin: string): AttemptReport {
  const attempt = requireCurrentAttempt(ctx, attemptId);
  // Both rows exist: the attempt references them with foreign keys.
  const testRow = getTestRow(ctx.db, attempt.test_id)!;
  const candidate = getCandidateRow(ctx.db, attempt.candidate_id)!;
  const [report] = buildAttemptReports(ctx, {
    testRow,
    questions: listQuestions(ctx.db, testRow.id),
    candidates: new Map([[candidate.id, candidate]]),
    attempts: [attempt],
    summaries: summarizeAttempts(ctx, testRow, [attempt]),
    origin,
  });
  return report!;
}

export function loadReportInput(
  ctx: AppContext,
  testId: number,
  options: { origin: string; timeZone: string; generatedBy: string },
): ReportInput {
  const results = loadTestResults(ctx, testId, options.origin);
  const questions = listQuestions(ctx.db, testId);
  return {
    appName: ctx.config.appName,
    test: results.test,
    questions,
    rows: results.rows,
    reports: buildAttemptReports(ctx, {
      testRow: results.testRow,
      questions,
      candidates: new Map(results.candidates.map((candidate) => [candidate.id, candidate])),
      attempts: results.attempts,
      summaries: results.summaries,
      origin: options.origin,
    }),
    timeZone: options.timeZone,
    generatedAt: ctx.now(),
    generatedBy: options.generatedBy,
  };
}

/** The requested IANA time zone, or `fallback` when it is missing or unknown to this runtime. */
export function resolveTimeZone(requested: unknown, fallback: string): string {
  if (typeof requested !== 'string' || requested === '') return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: requested });
    return requested;
  } catch {
    return fallback;
  }
}
