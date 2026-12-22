/**
 * AttemptSummary: the one place where the stored state of an attempt becomes the figures shown in the
 * results table, the candidate report and the Excel workbook.
 */
import type { AppContext } from '../../context';
import { parseJson, type Db } from '../../db';
import { answerResponse } from '../../db/queries';
import type { AnswerRow, AttemptRow, ProctorEventRow, QuestionRow, TestRow } from '../../db/rows';
import { summarizeUserAgent } from '../../lib/user-agent';
import type { QuestionType } from '../../../shared/constants';
import { rateIntegrity, totalAwayMs } from '../../../shared/integrity';
import { AWAY_TYPES, type ProctorEventType, type Severity } from '../../../shared/proctor';
import { isAnswered, percentOf } from '../../../shared/scoring';
import type { AnswerResponse, AttemptSummary, CodingConfig } from '../../../shared/types';

/** The stored response, or null when there is none or it does not fit the question (scored as blank too). */
export function responseFor(row: Pick<AnswerRow, 'response'>, type: QuestionType): AnswerResponse | null {
  const response = answerResponse(row);
  return response?.type === type ? response : null;
}

type AwayEvent = Parameters<typeof totalAwayMs>[0][number];

interface EventFigures {
  counts: Partial<Record<ProctorEventType, number>>;
  violations: number;
  away: AwayEvent[];
}

const NO_EVENTS: EventFigures = { counts: {}, violations: 0, away: [] };

function eventFiguresByAttempt(db: Db, attemptIds: readonly number[]): Map<number, EventFigures> {
  const ids = JSON.stringify(attemptIds);
  const byAttempt = new Map<number, EventFigures>();

  const countRows = db
    .prepare(
      `SELECT attempt_id, type, severity, COUNT(*) AS n
         FROM proctor_events WHERE attempt_id IN (SELECT value FROM json_each(?))
        GROUP BY attempt_id, type, severity`,
    )
    .all(ids) as { attempt_id: number; type: ProctorEventType; severity: Severity; n: number }[];
  for (const row of countRows) {
    let figures = byAttempt.get(row.attempt_id);
    if (!figures) byAttempt.set(row.attempt_id, (figures = { counts: {}, violations: 0, away: [] }));
    figures.counts[row.type] = (figures.counts[row.type] ?? 0) + row.n;
    if (row.severity === 'violation') figures.violations += row.n;
  }

  // Only the away episodes are needed one by one; a candidate can have hundreds of clipboard events.
  const awayRows = db
    .prepare(
      `SELECT attempt_id, type, occurred_at, duration_ms
         FROM proctor_events
        WHERE attempt_id IN (SELECT value FROM json_each(?)) AND type IN (SELECT value FROM json_each(?))`,
    )
    .all(ids, JSON.stringify(AWAY_TYPES)) as Pick<
    ProctorEventRow,
    'attempt_id' | 'type' | 'occurred_at' | 'duration_ms'
  >[];
  for (const row of awayRows) {
    byAttempt
      .get(row.attempt_id)
      ?.away.push({ type: row.type, occurredAt: row.occurred_at, durationMs: row.duration_ms });
  }
  return byAttempt;
}

interface LiveCounts {
  questionCount: number;
  answeredByAttempt: Map<number, number>;
}

/** The counters on an attempt row are written at submission, so attempts in progress are counted here. */
function liveCounts(db: Db, testId: number, attemptIds: readonly number[]): LiveCounts {
  const questions = new Map(
    (
      db.prepare('SELECT id, type, config FROM questions WHERE test_id = ?').all(testId) as Pick<
        QuestionRow,
        'id' | 'type' | 'config'
      >[]
    ).map((row) => [
      row.id,
      {
        type: row.type,
        starterCode:
          row.type === 'coding' ? parseJson<Partial<CodingConfig>>(row.config, {}).starterCode : undefined,
      },
    ]),
  );
  const answeredByAttempt = new Map<number, number>();
  const answers = db
    .prepare(
      `SELECT attempt_id, question_id, response
         FROM answers WHERE response IS NOT NULL AND attempt_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(attemptIds)) as Pick<AnswerRow, 'attempt_id' | 'question_id' | 'response'>[];
  for (const row of answers) {
    const question = questions.get(row.question_id);
    if (!question || !isAnswered(responseFor(row, question.type), question.starterCode)) continue;
    answeredByAttempt.set(row.attempt_id, (answeredByAttempt.get(row.attempt_id) ?? 0) + 1);
  }
  return { questionCount: questions.size, answeredByAttempt };
}

/** Pass as soon as the known marks reach the pass mark; fail only once no more marks can come in. */
function passState(attempt: AttemptRow, percent: number | null, passPercent: number | null): boolean | null {
  if (attempt.status !== 'submitted' || passPercent == null || percent == null) return null;
  if (percent >= passPercent) return true;
  return attempt.grading_status === 'complete' ? false : null;
}

/**
 * Summaries of the given attempts (all of `test`), keyed by attempt id. The number of queries does not
 * depend on the number of attempts: the results table of a big drive is refreshed every few seconds.
 */
export function summarizeAttempts(
  ctx: AppContext,
  test: Pick<TestRow, 'id' | 'pass_percent'>,
  attempts: readonly AttemptRow[],
): Map<number, AttemptSummary> {
  const now = ctx.now();
  const events = eventFiguresByAttempt(
    ctx.db,
    attempts.map((attempt) => attempt.id),
  );
  const open = attempts.filter((attempt) => attempt.status === 'in_progress').map((attempt) => attempt.id);
  const live = open.length > 0 ? liveCounts(ctx.db, test.id, open) : null;

  const summaries = new Map<number, AttemptSummary>();
  for (const row of attempts) {
    const { counts, violations, away } = events.get(row.id) ?? NO_EVENTS;
    const endedAt = row.submitted_at ?? now;
    const inProgress = row.status === 'in_progress';
    const awayMs = totalAwayMs(away, endedAt);
    const percent = percentOf(row.score, row.max_score);
    summaries.set(row.id, {
      id: row.id,
      status: row.status,
      submitReason: row.submit_reason,
      startedAt: row.started_at,
      deadlineAt: row.deadline_at,
      submittedAt: row.submitted_at,
      lastHeartbeatAt: row.last_heartbeat_at,
      timeTakenMs: endedAt - row.started_at,
      gradingStatus: row.grading_status,
      score: row.score,
      maxScore: row.max_score,
      percent,
      passed: passState(row, percent, test.pass_percent),
      scoreByType: {
        mcq: { score: row.score_mcq, max: row.max_mcq },
        subjective: { score: row.score_subjective, max: row.max_subjective },
        coding: { score: row.score_coding, max: row.max_coding },
      },
      answeredCount: inProgress ? (live?.answeredByAttempt.get(row.id) ?? 0) : row.answered_count,
      questionCount: inProgress ? (live?.questionCount ?? 0) : row.question_count,
      // Counted from the events: attempts.violation_count is only the counter toward the auto-submit
      // limit and starts again at 0 when an admin reopens the attempt.
      violationCount: violations,
      eventCounts: { ...counts },
      awayMs,
      integrity: rateIntegrity({
        violationCount: violations,
        awayMs,
        eventCounts: counts,
        submitReason: row.submit_reason,
      }),
      ip: row.ip,
      browser: summarizeUserAgent(row.user_agent),
    });
  }
  return summaries;
}
