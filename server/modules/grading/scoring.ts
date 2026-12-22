/**
 * Automatic scoring of answers and the totals stored on the attempt row (SPEC §5, §8).
 * Everything in this file is synchronous, so it can run inside a caller's transaction (finalizeAttempt
 * does exactly that). The asynchronous part of grading — running code — lives in ./grader.
 */
import type { AppContext } from '../../context';
import { parseJson, tx, type Db } from '../../db';
import { answerResponse, toQuestion } from '../../db/queries';
import type { AnswerRow, AttemptRow, QuestionRow } from '../../db/rows';
import type { GradingStatus, QuestionType } from '../../../shared/constants';
import { isAnswered, round2, scoreMcq } from '../../../shared/scoring';
import type { AnswerResponse, CodingConfig, Question } from '../../../shared/types';

/** The stored response, or null when there is none or it is not a response to this type of question. */
function responseOfType<T extends QuestionType>(
  row: Pick<AnswerRow, 'response'>,
  type: T,
): Extract<AnswerResponse, { type: T }> | null {
  const response = answerResponse(row);
  return response && response.type === type ? (response as Extract<AnswerResponse, { type: T }>) : null;
}

/**
 * The questions of a test without their test cases: deciding what can be scored at submit time does not
 * need them, and they can be large (every submission of a big drive passes through here).
 */
function questionsForScoring(db: Db, testId: number): Question[] {
  const rows = db
    .prepare('SELECT * FROM questions WHERE test_id = ? ORDER BY position, id')
    .all(testId) as QuestionRow[];
  return rows.map((row) => toQuestion(row));
}

interface AutoScoreCounts {
  mcqAnswers: number;
  queuedCodingAnswers: number;
}

/**
 * Builds the function that (re)applies automatic scoring to every answer of one attempt:
 * MCQ → scored now; blank subjective / blank coding → 0; non-blank subjective → NULL (waits for manual
 * marks); non-blank coding → NULL plus exactly one queued grading job.
 * It writes auto_score and grading_detail only: manual marks, grader and comment are never touched.
 * The statements are prepared once so a re-grade of a large test does not re-compile them per attempt.
 */
function createAutoScorer(ctx: AppContext, questions: Question[]): (attemptId: number) => AutoScoreCounts {
  const { db } = ctx;
  const ensureRow = db.prepare('INSERT OR IGNORE INTO answers (attempt_id, question_id) VALUES (?, ?)');
  const listRows = db.prepare('SELECT id, question_id, response FROM answers WHERE attempt_id = ?');
  const setAutoScore = db.prepare('UPDATE answers SET auto_score = ? WHERE id = ?');
  const setCodingScore = db.prepare('UPDATE answers SET auto_score = ?, grading_detail = NULL WHERE id = ?');
  const dropJobs = db.prepare('DELETE FROM grading_jobs WHERE answer_id = ?');
  const queueJob = db.prepare(
    "INSERT INTO grading_jobs (answer_id, status, tries, created_at) VALUES (?, 'queued', 0, ?)",
  );

  return (attemptId) => {
    for (const question of questions) ensureRow.run(attemptId, question.id);
    const rows = new Map(
      (listRows.all(attemptId) as Pick<AnswerRow, 'id' | 'question_id' | 'response'>[]).map((r) => [
        r.question_id,
        r,
      ]),
    );
    const counts: AutoScoreCounts = { mcqAnswers: 0, queuedCodingAnswers: 0 };
    for (const question of questions) {
      const row = rows.get(question.id);
      if (!row) continue;
      switch (question.type) {
        case 'mcq': {
          const selected = responseOfType(row, 'mcq')?.selectedOptionIds ?? [];
          setAutoScore.run(
            scoreMcq(question.config, selected, question.marks, question.negativeMarks),
            row.id,
          );
          counts.mcqAnswers += 1;
          break;
        }
        case 'subjective':
          setAutoScore.run(isAnswered(responseOfType(row, 'subjective')) ? null : 0, row.id);
          break;
        case 'coding':
          // At most one job per answer. Anything queued, running or finished for an earlier state of the
          // answer or the question is obsolete, and removing the row of a running job is what makes the
          // grader drop that run's result (see ownsJob in ./grader).
          dropJobs.run(row.id);
          if (isAnswered(responseOfType(row, 'coding'), question.config.starterCode)) {
            setCodingScore.run(null, row.id);
            queueJob.run(row.id, ctx.now());
            counts.queuedCodingAnswers += 1;
          } else {
            setCodingScore.run(0, row.id);
          }
          break;
      }
    }
    return counts;
  };
}

interface TotalsRow {
  type: QuestionType;
  marks: number;
  config: QuestionRow['config'];
  answer_id: number | null;
  response: string | null;
  score: number | null;
}

function totalsRowIsAnswered(row: TotalsRow): boolean {
  if (row.response == null) return false;
  switch (row.type) {
    case 'mcq':
      return isAnswered(responseOfType(row, 'mcq'));
    case 'subjective':
      return isAnswered(responseOfType(row, 'subjective'));
    case 'coding':
      return isAnswered(
        responseOfType(row, 'coding'),
        parseJson<Partial<CodingConfig>>(row.config, {}).starterCode ?? '',
      );
  }
}

/**
 * Recalculates the counters and totals of one attempt and stores them. `asInProgress` forces the
 * in-progress shape (no score yet) regardless of attempts.status; a reopen uses it so the result does
 * not depend on whether the status was flipped before or after the reset.
 */
function writeAttemptTotals(db: Db, attemptId: number, asInProgress: boolean): void {
  const attempt = db.prepare('SELECT id, test_id, status FROM attempts WHERE id = ?').get(attemptId) as
    Pick<AttemptRow, 'id' | 'test_id' | 'status'> | undefined;
  if (!attempt) return;

  // Marks are read from the questions table (not cached on the answer) so that an edit to a question's
  // marks shows up in max_score with the next recompute.
  const rows = db
    .prepare(
      `SELECT q.type, q.marks, q.config, a.id AS answer_id, a.response, a.score
       FROM questions q LEFT JOIN answers a ON a.question_id = q.id AND a.attempt_id = ?
       WHERE q.test_id = ?`,
    )
    .all(attemptId, attempt.test_id) as TotalsRow[];

  const max: Record<QuestionType, number> = { mcq: 0, subjective: 0, coding: 0 };
  const score: Record<QuestionType, number> = { mcq: 0, subjective: 0, coding: 0 };
  let answeredCount = 0;
  let hasUnscoredAnswer = false;
  for (const row of rows) {
    max[row.type] += row.marks;
    if (row.answer_id == null) continue;
    if (row.score == null) hasUnscoredAnswer = true;
    else score[row.type] += row.score;
    if (totalsRowIsAnswered(row)) answeredCount += 1;
  }
  const maxByType = { mcq: round2(max.mcq), subjective: round2(max.subjective), coding: round2(max.coding) };
  const maxScore = round2(maxByType.mcq + maxByType.subjective + maxByType.coding);

  const submitted = attempt.status === 'submitted' && !asInProgress;
  let gradingStatus: GradingStatus = 'pending';
  let total: number | null = null;
  let scoreByType = { mcq: 0, subjective: 0, coding: 0 };
  if (submitted) {
    scoreByType = {
      mcq: round2(score.mcq),
      subjective: round2(score.subjective),
      coding: round2(score.coding),
    };
    total = round2(scoreByType.mcq + scoreByType.subjective + scoreByType.coding);
    const jobOutstanding =
      db
        .prepare(
          `SELECT 1 FROM grading_jobs j JOIN answers a ON a.id = j.answer_id
           WHERE a.attempt_id = ? AND j.status IN ('queued', 'running') LIMIT 1`,
        )
        .get(attemptId) !== undefined;
    gradingStatus = jobOutstanding ? 'pending' : hasUnscoredAnswer ? 'needs_review' : 'complete';
  }

  db.prepare(
    `UPDATE attempts SET grading_status = ?, score = ?, max_score = ?, score_mcq = ?, max_mcq = ?,
                         score_subjective = ?, max_subjective = ?, score_coding = ?, max_coding = ?,
                         answered_count = ?, question_count = ?
     WHERE id = ?`,
  ).run(
    gradingStatus,
    total,
    maxScore,
    scoreByType.mcq,
    maxByType.mcq,
    scoreByType.subjective,
    maxByType.subjective,
    scoreByType.coding,
    maxByType.coding,
    answeredCount,
    rows.length,
    attemptId,
  );
}

/**
 * Called by finalizeAttempt inside its transaction, right after the attempt became 'submitted'.
 * Ensures an answers row exists for every question of the test, scores MCQ answers, zero-scores blank
 * answers, queues a grading job for every non-blank coding answer, then recomputes the attempt totals.
 * Synchronous (better-sqlite3); must not await. Does nothing for an unknown attempt.
 */
export function gradeAttemptOnSubmit(ctx: AppContext, attemptId: number): void {
  tx(ctx.db, () => {
    const attempt = ctx.db.prepare('SELECT test_id FROM attempts WHERE id = ?').get(attemptId) as
      Pick<AttemptRow, 'test_id'> | undefined;
    if (!attempt) return;
    createAutoScorer(ctx, questionsForScoring(ctx.db, attempt.test_id))(attemptId);
    writeAttemptTotals(ctx.db, attemptId, false);
  });
}

/**
 * Recomputes attempts.score, the per-type sub-totals, the maxima, answered/question counts and
 * grading_status from the answers, the questions and the grading jobs as they are now:
 *  - in progress: score NULL, sub-totals 0, grading_status 'pending';
 *  - submitted: score = sum of the known answer scores (a manual score wins over the automatic one;
 *    unscored answers count as 0; the total may be negative with negative marking), and grading_status =
 *    'pending' while a grading job of the attempt is queued or running, else 'needs_review' while any
 *    answer has no score, else 'complete'.
 * Does nothing for an unknown attempt.
 */
export function recomputeAttemptScore(ctx: AppContext, attemptId: number): void {
  tx(ctx.db, () => writeAttemptTotals(ctx.db, attemptId, false));
}

/**
 * Used when an admin reopens a submitted attempt (the candidate may change answers, so nothing graded so
 * far stays valid): deletes the attempt's grading jobs, clears auto and manual scores, grader, comment and
 * grading detail of every answer, and resets the attempt's totals to the in-progress state (whatever
 * attempts.status is at the time of the call). A grading run still in flight for one of the deleted jobs
 * has its result dropped.
 */
export function resetAttemptGrading(ctx: AppContext, attemptId: number): void {
  tx(ctx.db, () => {
    ctx.db
      .prepare('DELETE FROM grading_jobs WHERE answer_id IN (SELECT id FROM answers WHERE attempt_id = ?)')
      .run(attemptId);
    ctx.db
      .prepare(
        `UPDATE answers SET auto_score = NULL, manual_score = NULL, graded_by = NULL, graded_at = NULL,
                            grader_comment = '', grading_detail = NULL
         WHERE attempt_id = ?`,
      )
      .run(attemptId);
    writeAttemptTotals(ctx.db, attemptId, true);
  });
}

/**
 * Re-grade (SPEC §4, §8): re-applies automatic scoring to every SUBMITTED attempt of the test with the
 * questions as they are now — fresh MCQ scores, and every non-blank coding answer queued again (its old
 * result is cleared and a run still in flight is discarded). Manual scores stay as they are.
 * In-progress attempts are skipped; they are graded when they are submitted.
 */
export function regradeTest(
  ctx: AppContext,
  testId: number,
): { rescoredMcqAnswers: number; queuedCodingAnswers: number } {
  const result = tx(ctx.db, () => {
    const totals = { rescoredMcqAnswers: 0, queuedCodingAnswers: 0 };
    const attempts = ctx.db
      .prepare("SELECT id FROM attempts WHERE test_id = ? AND status = 'submitted' ORDER BY id")
      .all(testId) as Pick<AttemptRow, 'id'>[];
    if (attempts.length === 0) return totals;
    const autoScore = createAutoScorer(ctx, questionsForScoring(ctx.db, testId));
    for (const attempt of attempts) {
      const counts = autoScore(attempt.id);
      totals.rescoredMcqAnswers += counts.mcqAnswers;
      totals.queuedCodingAnswers += counts.queuedCodingAnswers;
      writeAttemptTotals(ctx.db, attempt.id, false);
    }
    return totals;
  });
  ctx.kickGrader();
  return result;
}
