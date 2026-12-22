/**
 * The in-process grading loop (SPEC §8): claims queued grading_jobs, runs the answer's code against every
 * test case of its question in the Python sandbox and stores the score.
 *
 * Shape of the loop: kick() schedules a pump on a later tick; the pump claims jobs (never more than
 * graderConcurrency in flight) and starts one asynchronous "flight" per job; a finished flight schedules
 * the next pump. Database work happens in short synchronous transactions before and after the awaits —
 * a transaction is never open while code runs.
 */
import type { AppContext } from '../../context';
import { tx } from '../../db';
import { answerResponse, getQuestion } from '../../db/queries';
import type { AnswerRow, GradingJobRow } from '../../db/rows';
import { errorFields } from '../../lib/logger';
import { PYTHON } from '../../../shared/constants';
import { isAnswered, outputsMatch, scoreCoding } from '../../../shared/scoring';
import type {
  CaseResult,
  CaseStatus,
  CodingGradingDetail,
  CodingQuestion,
  RunResult,
  TestCase,
} from '../../../shared/types';
import { recomputeAttemptScore } from './scoring';

/** SPEC §8: a job that hits an internal error is retried twice, so it gets three tries in total. */
export const MAX_GRADING_TRIES = 3;
/** Stored on an answer whose grading never finished because the server stopped during each try. */
export const INTERRUPTED_MESSAGE =
  'The server stopped each time it graded this answer. Mark it by hand, or run the grading again.';

/** How long the loop waits before looking at the queue again after the database refused a claim. */
const PUMP_RETRY_MS = 1_000;

export interface GraderHandle {
  /** Stops taking jobs and waits for running ones. */
  stop(): Promise<void>;
  /** Resolves when the queue is empty and nothing is running (used by tests). */
  whenIdle(): Promise<void>;
}

/** One claimed try of one job. Its object identity is what ties a flight to the job (see ownsJob). */
interface Claim {
  jobId: number;
  answerId: number;
  /** grading_jobs.tries after the claim (1 for the first try). */
  tries: number;
}

function clipStored(text: string): string {
  if (text.length <= PYTHON.storedOutputChars) return text;
  let end = PYTHON.storedOutputChars;
  // Do not cut a surrogate pair in half: the lone half would be stored as a broken character.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return clipStored(message.trim() || 'Unknown error');
}

function caseStatus(result: RunResult, expectedOutput: string): CaseStatus {
  if (result.status !== 'ok') return result.status;
  const matches = outputsMatch(result.stdout, expectedOutput);
  if (matches && result.exitCode === 0) return 'passed';
  // The sandbox never reports 'ok' with a non-zero exit code; if a runner ever does, the case has not
  // passed (SPEC §5 requires exit code 0) and the exit code is the reason.
  return matches ? 'runtime_error' : 'wrong_answer';
}

function emptyCase(testCase: TestCase, status: CaseStatus): CaseResult {
  return {
    testCaseId: testCase.id,
    isSample: testCase.isSample,
    weight: testCase.weight,
    status,
    timeMs: 0,
    stdout: '',
    stderr: '',
  };
}

/** Float sums of decimal weights (0.1 + 0.2) are tidied so the stored detail reads like the inputs. */
function tidyWeight(weight: number): number {
  return Math.round(weight * 1e6) / 1e6;
}

function buildDetail(cases: CaseResult[], gradedAt: number, error?: string): CodingGradingDetail {
  let passedCount = 0;
  let passedWeight = 0;
  let totalWeight = 0;
  for (const c of cases) {
    totalWeight += c.weight;
    if (c.status === 'passed') {
      passedCount += 1;
      passedWeight += c.weight;
    }
  }
  return {
    kind: 'coding',
    cases,
    passedCount,
    totalCount: cases.length,
    passedWeight: tidyWeight(passedWeight),
    totalWeight: tidyWeight(totalWeight),
    gradedAt,
    ...(error !== undefined ? { error } : {}),
  };
}

/** Starts the in-process grading loop and sets ctx.kickGrader. */
export function startGrader(ctx: AppContext): GraderHandle {
  const { db } = ctx;
  const concurrency = Math.max(1, ctx.config.graderConcurrency);
  /** Which claim currently owns each running job id. */
  const owners = new Map<number, Claim>();
  const flights = new Set<Promise<void>>();
  let idleWaiters: Array<() => void> = [];
  let pumpScheduled = false;
  let stopped = false;

  /**
   * Wakes the loop. It is called from inside open transactions (finalizeAttempt, regradeTest), so it must
   * not touch the database here; the pump runs on a later tick, when that transaction has committed or
   * rolled back.
   */
  const kick = (): void => {
    if (stopped || pumpScheduled) return;
    pumpScheduled = true;
    // Deliberately not unref()'d: an unref'd immediate does not wake the event loop, so the pump would
    // sit there until unrelated I/O happened to arrive. It fires on the next loop turn and is gone, so it
    // cannot keep the process alive either.
    setImmediate(pump);
  };

  const hasQueuedJobs = (): boolean => {
    try {
      return db.prepare("SELECT 1 FROM grading_jobs WHERE status = 'queued' LIMIT 1").get() !== undefined;
    } catch {
      // The database is gone (closed during shutdown): nothing more will ever be claimed.
      return false;
    }
  };

  const isIdle = (): boolean => {
    if (flights.size > 0) return false;
    if (stopped) return true;
    return !pumpScheduled && !hasQueuedJobs();
  };

  const settleIdle = (): void => {
    if (idleWaiters.length === 0 || !isIdle()) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const claimNext = (): Claim | null =>
    tx(db, () => {
      const job = db
        .prepare("SELECT * FROM grading_jobs WHERE status = 'queued' ORDER BY id LIMIT 1")
        .get() as GradingJobRow | undefined;
      if (!job) return null;
      db.prepare(
        "UPDATE grading_jobs SET status = 'running', started_at = ?, tries = tries + 1 WHERE id = ?",
      ).run(ctx.now(), job.id);
      return { jobId: job.id, answerId: job.answer_id, tries: job.tries + 1 };
    });

  /**
   * Whether this claim still owns its job, i.e. whether its result may be written.
   * The row is checked because reopening or deleting the attempt and re-grading the test remove the job
   * (the result is then stale and is dropped). The in-memory owner is checked too because SQLite reuses
   * the id of a deleted row: a new job can get the id of the one we claimed, and once the loop has claimed
   * that one as well, the row alone (same id, 'running', same tries) cannot tell the two runs apart.
   */
  const ownsJob = (claim: Claim): boolean => {
    if (owners.get(claim.jobId) !== claim) return false;
    const job = db
      .prepare('SELECT answer_id, status, tries FROM grading_jobs WHERE id = ?')
      .get(claim.jobId) as Pick<GradingJobRow, 'answer_id' | 'status' | 'tries'> | undefined;
    return (
      job !== undefined &&
      job.status === 'running' &&
      job.tries === claim.tries &&
      job.answer_id === claim.answerId
    );
  };

  const storeResult = (
    claim: Claim,
    attemptId: number,
    score: number,
    detail: CodingGradingDetail | null,
  ): void => {
    tx(db, () => {
      if (!ownsJob(claim)) return;
      db.prepare('UPDATE answers SET auto_score = ?, grading_detail = ? WHERE id = ?').run(
        score,
        detail ? JSON.stringify(detail) : null,
        claim.answerId,
      );
      db.prepare("UPDATE grading_jobs SET status = 'done', error = NULL, finished_at = ? WHERE id = ?").run(
        ctx.now(),
        claim.jobId,
      );
      recomputeAttemptScore(ctx, attemptId);
    });
  };

  /** A try that could not grade: back to the queue, or — after the last try — failed for good. */
  const storeFailure = (claim: Claim, attemptId: number, message: string, cases: CaseResult[]): void => {
    const outcome = tx(db, () => {
      if (!ownsJob(claim)) return 'stale';
      if (claim.tries < MAX_GRADING_TRIES) {
        db.prepare("UPDATE grading_jobs SET status = 'queued', error = ? WHERE id = ?").run(
          message,
          claim.jobId,
        );
        return 'retry';
      }
      db.prepare("UPDATE grading_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(
        message,
        ctx.now(),
        claim.jobId,
      );
      // auto_score stays NULL: the answer shows up as "needs review" and an admin can mark it or re-grade.
      db.prepare('UPDATE answers SET auto_score = NULL, grading_detail = ? WHERE id = ?').run(
        JSON.stringify(buildDetail(cases, ctx.now(), message)),
        claim.answerId,
      );
      recomputeAttemptScore(ctx, attemptId);
      return 'failed';
    });
    const fields = { jobId: claim.jobId, answerId: claim.answerId, tries: claim.tries, error: message };
    if (outcome === 'retry') ctx.logger.warn('Grading try failed; the job will be retried', fields);
    else if (outcome === 'failed') ctx.logger.error('Grading failed; the answer needs manual review', fields);
  };

  /**
   * Runs the test cases one after another. Returns null when the job was taken away meanwhile.
   * `error` is set when the try could not grade (the runner failed, not the candidate's program).
   */
  const runCases = async (
    claim: Claim,
    question: CodingQuestion,
    code: string,
  ): Promise<{ cases: CaseResult[]; error: string | null } | null> => {
    const cases: CaseResult[] = [];
    let spentMs = 0;
    let error: string | null = null;
    for (const testCase of question.testCases) {
      if (error !== null || spentMs > PYTHON.maxGradingMsPerAnswer) {
        cases.push(emptyCase(testCase, 'not_run'));
        continue;
      }
      // Do not keep a sandbox worker busy for a result that would be dropped anyway.
      if (!ownsJob(claim)) return null;
      let result: RunResult;
      try {
        result = await ctx.python.run({
          code,
          stdin: testCase.input,
          timeLimitMs: question.config.timeLimitMs,
          maxOutputBytes: PYTHON.maxOutputBytes,
        });
      } catch (thrown) {
        error = errorText(thrown);
        cases.push({ ...emptyCase(testCase, 'internal_error'), stderr: error });
        continue;
      }
      spentMs += result.timeMs;
      cases.push({
        ...emptyCase(testCase, caseStatus(result, testCase.expectedOutput)),
        timeMs: result.timeMs,
        stdout: clipStored(result.stdout),
        stderr: clipStored(result.stderr),
      });
      if (result.status === 'internal_error') error = errorText(result.stderr || 'The Python runner failed');
    }
    return { cases, error };
  };

  /** One try of one job, from loading the answer to storing the outcome. Never rejects. */
  const fly = async (claim: Claim): Promise<void> => {
    let attemptId: number | null = null;
    try {
      const answer = db
        .prepare('SELECT attempt_id, question_id, response FROM answers WHERE id = ?')
        .get(claim.answerId) as Pick<AnswerRow, 'attempt_id' | 'question_id' | 'response'> | undefined;
      // The attempt was deleted while the job waited; the job row went with it.
      if (!answer) return;
      attemptId = answer.attempt_id;
      const question = getQuestion(db, answer.question_id);
      if (!question || question.type !== 'coding')
        throw new Error('The answer does not belong to a coding question');

      const response = answerResponse(answer);
      const coding = response?.type === 'coding' ? response : null;
      if (!coding || !isAnswered(coding, question.config.starterCode)) {
        // Blank code scores 0 without running (the starter code may have been edited since the job was queued).
        storeResult(claim, attemptId, 0, null);
        return;
      }

      const run = await runCases(claim, question, coding.code);
      if (!run) return;
      if (run.error !== null) {
        storeFailure(claim, attemptId, run.error, run.cases);
        return;
      }
      const detail = buildDetail(run.cases, ctx.now());
      storeResult(
        claim,
        attemptId,
        scoreCoding(question.marks, detail.passedWeight, detail.totalWeight),
        detail,
      );
    } catch (thrown) {
      try {
        if (attemptId === null) throw thrown;
        storeFailure(claim, attemptId, errorText(thrown), []);
      } catch (error) {
        ctx.logger.error('Grader could not record the outcome of a job', {
          jobId: claim.jobId,
          ...errorFields(error),
        });
      }
    }
  };

  const launch = (claim: Claim): void => {
    owners.set(claim.jobId, claim);
    const flight: Promise<void> = fly(claim).then(() => {
      if (owners.get(claim.jobId) === claim) owners.delete(claim.jobId);
      flights.delete(flight);
      kick();
      settleIdle();
    });
    flights.add(flight);
  };

  function pump(): void {
    pumpScheduled = false;
    if (stopped) return;
    try {
      while (flights.size < concurrency) {
        const claim = claimNext();
        if (!claim) break;
        launch(claim);
      }
    } catch (error) {
      // Queued jobs are not lost, but nothing else would wake the loop until the next submission.
      ctx.logger.error('Grader could not read the job queue; trying again shortly', errorFields(error));
      setTimeout(kick, PUMP_RETRY_MS).unref();
    }
    settleIdle();
  }

  // Jobs a previous process was running when it stopped never finished: run them again. A job that was
  // running at every one of its tries is the exception: if grading that answer is what stops the process,
  // running it at each start would keep the server down for as long as the answer is in the queue.
  tx(db, () => {
    const now = ctx.now();
    const stuck = db
      .prepare(
        `SELECT j.id, j.answer_id, a.attempt_id FROM grading_jobs j JOIN answers a ON a.id = j.answer_id
          WHERE j.status = 'running' AND j.tries >= ?`,
      )
      .all(MAX_GRADING_TRIES) as { id: number; answer_id: number; attempt_id: number }[];
    for (const job of stuck) {
      db.prepare("UPDATE grading_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(
        INTERRUPTED_MESSAGE,
        now,
        job.id,
      );
      db.prepare('UPDATE answers SET auto_score = NULL, grading_detail = ? WHERE id = ?').run(
        JSON.stringify(buildDetail([], now, INTERRUPTED_MESSAGE)),
        job.answer_id,
      );
      recomputeAttemptScore(ctx, job.attempt_id);
      ctx.logger.error('Grading was interrupted at every try; the answer needs manual review', {
        jobId: job.id,
        answerId: job.answer_id,
      });
    }
    db.prepare("UPDATE grading_jobs SET status = 'queued' WHERE status = 'running'").run();
  });
  ctx.kickGrader = kick;
  kick();

  return {
    async stop() {
      stopped = true;
      await Promise.all([...flights]);
      settleIdle();
    },
    whenIdle() {
      if (isIdle()) return Promise.resolve();
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
        kick();
      });
    },
  };
}
