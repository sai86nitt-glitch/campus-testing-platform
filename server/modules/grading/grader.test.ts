import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerGradingDetail, getAttemptRow, listAnswerRows } from '../../db/queries';
import type { AnswerRow, AttemptRow, GradingJobRow } from '../../db/rows';
import { silentLogger } from '../../lib/logger';
import type { PythonRunRequest } from '../../sandbox/pool';
import {
  createHarness,
  FakePython,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedQuestion,
  seedSampleQuestions,
  seedTest,
  type Harness,
} from '../../testing';
import { PYTHON } from '../../../shared/constants';
import type { CodingQuestion, RunResult, TestCaseInput } from '../../../shared/types';
import { finalizeAttempt } from '../lifecycle';
import { INTERRUPTED_MESSAGE } from './grader';
import { MAX_GRADING_TRIES, regradeTest, resetAttemptGrading, startGrader } from './index';

type Handler = (request: PythonRunRequest) => Partial<RunResult> | Promise<Partial<RunResult>>;

/** What a correct solution of the sample question ("print the sum of two integers") prints. */
function sum(stdin = ''): string {
  const total = stdin
    .trim()
    .split(/\s+/)
    .map(Number)
    .reduce((a, b) => a + b, 0);
  return `${total}\n`;
}
const correct: Handler = (request) => ({ stdout: sum(request.stdin) });

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Lets everything that is already scheduled (promise callbacks, setImmediate pumps) run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('grader', () => {
  let h: Harness;
  let python: FakePython;
  afterEach(async () => {
    await h.close();
  });

  async function setup(
    handler: Handler = correct,
    graderConcurrency = 1,
  ): Promise<{ testId: number; coding: CodingQuestion }> {
    python = new FakePython(handler);
    h = await createHarness({ python, config: { graderConcurrency } });
    const testId = seedTest(h.ctx).id;
    const coding = seedSampleQuestions(h.ctx, testId).find((q) => q.type === 'coding');
    if (coding?.type !== 'coding') throw new Error('expected a coding question');
    return { testId, coding };
  }

  function codingQuestion(testId: number, testCases: TestCaseInput[], marks = 10): CodingQuestion {
    return seedQuestion(h.ctx, testId, {
      type: 'coding',
      title: 'Extra',
      body: 'Solve it.',
      marks,
      timeLimitMs: 2000,
      testCases,
    }) as CodingQuestion;
  }

  /** A new candidate submits `code` for `question`. */
  function submitCode(
    testId: number,
    question: CodingQuestion,
    code: string,
  ): { attempt: AttemptRow; answerId: number } {
    const { attempt } = seedAttempt(h.ctx, seedCandidate(h.ctx, testId));
    const answerId = seedAnswer(h.ctx, attempt.id, question.id, { type: 'coding', code });
    expect(finalizeAttempt(h.ctx, attempt.id, 'candidate')).toBe(true);
    return { attempt, answerId };
  }

  function answer(answerId: number): AnswerRow {
    return h.ctx.db.prepare('SELECT * FROM answers WHERE id = ?').get(answerId) as AnswerRow;
  }

  function detail(answerId: number) {
    const parsed = answerGradingDetail(answer(answerId));
    if (!parsed) throw new Error('no grading detail stored');
    return parsed;
  }

  function jobs(): GradingJobRow[] {
    return h.ctx.db.prepare('SELECT * FROM grading_jobs ORDER BY id').all() as GradingJobRow[];
  }

  function attemptRow(id: number): AttemptRow {
    return getAttemptRow(h.ctx.db, id)!;
  }

  it('runs every test case in order and stores score, per-case detail, job state and attempt totals', async () => {
    const { testId, coding } = await setup();
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, coding, 'print(sum(map(int, input().split())))');
    expect(attemptRow(attempt.id).grading_status).toBe('pending');
    h.clock.advance(250);
    await grader.whenIdle();

    expect(python.calls).toEqual(
      coding.testCases.map((c) => ({
        code: 'print(sum(map(int, input().split())))',
        stdin: c.input,
        timeLimitMs: 5000,
        maxOutputBytes: PYTHON.maxOutputBytes,
      })),
    );
    expect(answer(answerId)).toMatchObject({ auto_score: 10, manual_score: null, score: 10 });
    expect(detail(answerId)).toEqual({
      kind: 'coding',
      cases: coding.testCases.map((c) => ({
        testCaseId: c.id,
        isSample: c.isSample,
        weight: c.weight,
        status: 'passed',
        timeMs: 1,
        stdout: c.expectedOutput,
        stderr: '',
      })),
      passedCount: 3,
      totalCount: 3,
      passedWeight: 4,
      totalWeight: 4,
      gradedAt: h.ctx.now(),
    });
    expect(jobs()).toEqual([
      expect.objectContaining({
        answer_id: answerId,
        status: 'done',
        tries: 1,
        error: null,
        started_at: h.ctx.now(),
        finished_at: h.ctx.now(),
      }),
    ]);
    expect(attemptRow(attempt.id)).toMatchObject({
      grading_status: 'complete',
      score: 10,
      score_coding: 10,
      max_coding: 10,
    });
  });

  it('scores by the weight of the passed cases', async () => {
    // Sample weights are 1, 1 and 2; only the case named by the code passes.
    const { testId, coding } = await setup((request) => ({
      stdout: request.code.split(',').includes(request.stdin!.trim()) ? sum(request.stdin) : 'wrong\n',
    }));
    const grader = h.startGrader();
    const [first, second, heavy] = coding.testCases.map((c) => c.input.trim());
    const onlyHeavy = submitCode(testId, coding, `${heavy}`);
    const twoLight = submitCode(testId, coding, `${first},${second}`);
    const oneLight = submitCode(testId, coding, `${second}`);
    const none = submitCode(testId, coding, 'nothing');
    await grader.whenIdle();

    expect(answer(onlyHeavy.answerId).auto_score).toBe(5);
    expect(detail(onlyHeavy.answerId)).toMatchObject({
      passedCount: 1,
      totalCount: 3,
      passedWeight: 2,
      totalWeight: 4,
    });
    expect(detail(onlyHeavy.answerId).cases.map((c) => c.status)).toEqual([
      'wrong_answer',
      'wrong_answer',
      'passed',
    ]);
    expect(answer(twoLight.answerId).auto_score).toBe(5);
    expect(detail(twoLight.answerId)).toMatchObject({ passedCount: 2, passedWeight: 2 });
    expect(answer(oneLight.answerId).auto_score).toBe(2.5);
    expect(answer(none.answerId).auto_score).toBe(0);
    expect(attemptRow(none.attempt.id)).toMatchObject({ grading_status: 'complete', score: 0 });
    expect(attemptRow(oneLight.attempt.id)).toMatchObject({ grading_status: 'complete', score: 2.5 });
  });

  it('rounds the score and keeps decimal weights readable', async () => {
    const { testId } = await setup((request) => ({ stdout: request.stdin === 'c' ? 'no' : 'ok' }));
    const question = codingQuestion(
      testId,
      [
        { input: 'a', expectedOutput: 'ok', isSample: false, weight: 0.1 },
        { input: 'b', expectedOutput: 'ok', isSample: false, weight: 0.2 },
        { input: 'c', expectedOutput: 'ok', isSample: false, weight: 0.7 },
      ],
      7,
    );
    const grader = h.startGrader();
    const { answerId } = submitCode(testId, question, 'code');
    await grader.whenIdle();
    // 0.1 + 0.2 is 0.30000000000000004 in floating point; 7 × 0.3 = 2.1.
    expect(detail(answerId)).toMatchObject({ passedWeight: 0.3, totalWeight: 1 });
    expect(answer(answerId).auto_score).toBe(2.1);
  });

  it('maps each run outcome to its case status and stores truncated output', async () => {
    const long = 'x'.repeat(PYTHON.storedOutputChars + 500);
    const outcomes: Record<string, Partial<RunResult>> = {
      pass: { stdout: 'line one  \r\nline two\n\n\n' },
      wrong: { stdout: 'line one\nline 2\n' },
      exit: { status: 'ok', exitCode: 3, stdout: 'line one\nline two\n' },
      crash: {
        status: 'runtime_error',
        exitCode: 1,
        stdout: 'partial',
        stderr: 'Traceback (most recent call last):\nZeroDivisionError',
      },
      slow: { status: 'timeout', exitCode: null, timeMs: 2000 },
      memory: { status: 'memory_limit', exitCode: 1, stderr: 'MemoryError' },
      flood: { status: 'output_limit', exitCode: null, stdout: long, stderr: long, outputTruncated: true },
      longpass: { stdout: long },
    };
    const { testId } = await setup((request) => outcomes[request.stdin!]!);
    const question = codingQuestion(
      testId,
      Object.keys(outcomes).map((name) => ({
        input: name,
        expectedOutput: name === 'longpass' ? long : 'line one\nline two',
        isSample: false,
      })),
      8,
    );
    const grader = h.startGrader();
    const { answerId } = submitCode(testId, question, 'code');
    await grader.whenIdle();

    const cases = detail(answerId).cases;
    expect(cases.map((c) => c.status)).toEqual([
      'passed',
      'wrong_answer',
      'runtime_error',
      'runtime_error',
      'timeout',
      'memory_limit',
      'output_limit',
      'passed',
    ]);
    expect(cases[3]).toMatchObject({
      stdout: 'partial',
      stderr: 'Traceback (most recent call last):\nZeroDivisionError',
    });
    expect(cases[4]!.timeMs).toBe(2000);
    expect(cases[6]!.stdout).toBe('x'.repeat(PYTHON.storedOutputChars));
    expect(cases[6]!.stderr).toBe('x'.repeat(PYTHON.storedOutputChars));
    // Output is compared in full and only then cut for storage.
    expect(cases[7]!.stdout).toHaveLength(PYTHON.storedOutputChars);
    expect(detail(answerId)).toMatchObject({ passedCount: 2, totalCount: 8 });
    expect(answer(answerId).auto_score).toBe(2);
    expect(python.calls.every((c) => c.timeLimitMs === 2000)).toBe(true);
  });

  it('does not store half of a surrogate pair when it cuts output', async () => {
    const stdout = `${'a'.repeat(PYTHON.storedOutputChars - 1)}😀tail`;
    const { testId } = await setup(() => ({ stdout }));
    const question = codingQuestion(testId, [{ input: '', expectedOutput: 'x', isSample: false }]);
    const grader = h.startGrader();
    const { answerId } = submitCode(testId, question, 'code');
    await grader.whenIdle();
    expect(detail(answerId).cases[0]!.stdout).toBe('a'.repeat(PYTHON.storedOutputChars - 1));
  });

  it('stops running cases once the time budget of the answer is used up; the rest count as failed', async () => {
    // Two cases use the budget exactly (not exceeded yet), the third goes over it.
    const perCase = PYTHON.maxGradingMsPerAnswer / 2;
    const { testId } = await setup(() => ({ stdout: 'ok', timeMs: perCase }));
    const question = codingQuestion(
      testId,
      [1, 2, 3, 4, 5].map((n) => ({ input: `${n}`, expectedOutput: 'ok', isSample: false })),
    );
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, question, 'code');
    await grader.whenIdle();

    expect(python.calls.map((c) => c.stdin)).toEqual(['1', '2', '3']);
    const cases = detail(answerId).cases;
    expect(cases.map((c) => c.status)).toEqual(['passed', 'passed', 'passed', 'not_run', 'not_run']);
    expect(cases[4]).toEqual({
      testCaseId: question.testCases[4]!.id,
      isSample: false,
      weight: 1,
      status: 'not_run',
      timeMs: 0,
      stdout: '',
      stderr: '',
    });
    expect(detail(answerId)).toMatchObject({
      passedCount: 3,
      totalCount: 5,
      passedWeight: 3,
      totalWeight: 5,
    });
    expect(detail(answerId).error).toBeUndefined();
    expect(answer(answerId).auto_score).toBe(6);
    expect(jobs()[0]).toMatchObject({ status: 'done', tries: 1 });
    expect(attemptRow(attempt.id).grading_status).toBe('complete');
  });

  it('scores a coding question without test cases 0 with an empty case list', async () => {
    const { testId } = await setup();
    const question = codingQuestion(testId, []);
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, question, 'print(1)');
    await grader.whenIdle();
    expect(python.calls).toHaveLength(0);
    expect(answer(answerId).auto_score).toBe(0);
    expect(detail(answerId)).toMatchObject({
      cases: [],
      passedCount: 0,
      totalCount: 0,
      passedWeight: 0,
      totalWeight: 0,
    });
    expect(jobs()[0]!.status).toBe('done');
    expect(attemptRow(attempt.id)).toMatchObject({ grading_status: 'complete', score: 0 });
  });

  it('scores 0 without running when the code has become blank by the time the job is graded', async () => {
    const { testId, coding } = await setup();
    const code = 'print(sum(map(int, input().split())))';
    const { answerId } = submitCode(testId, coding, code);
    expect(jobs()).toHaveLength(1);
    h.ctx.db
      .prepare('UPDATE questions SET config = ? WHERE id = ?')
      .run(JSON.stringify({ ...coding.config, starterCode: code }), coding.id);
    await h.startGrader().whenIdle();
    expect(python.calls).toHaveLength(0);
    expect(answer(answerId)).toMatchObject({ auto_score: 0, grading_detail: null });
    expect(jobs()[0]!.status).toBe('done');
  });

  it('retries a try that hit an internal error and still grades when a later try works', async () => {
    let failuresLeft = 2;
    const { testId, coding } = await setup((request) => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        return { status: 'internal_error', exitCode: null, stderr: 'Python worker exited unexpectedly (1)' };
      }
      return correct(request);
    });
    const warn = vi.fn();
    const error = vi.fn();
    h.ctx.logger = { ...silentLogger, warn, error };
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, coding, 'code');
    await grader.whenIdle();

    // Two tries stopped at their first case, the third ran all three.
    expect(python.calls).toHaveLength(1 + 1 + 3);
    expect(jobs()).toEqual([expect.objectContaining({ status: 'done', tries: 3, error: null })]);
    expect(answer(answerId).auto_score).toBe(10);
    expect(detail(answerId).error).toBeUndefined();
    expect(attemptRow(attempt.id)).toMatchObject({ grading_status: 'complete', score: 10 });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });

  it('gives up after three failed tries: job failed, answer unscored with the error, attempt needs review', async () => {
    const { testId, coding } = await setup();
    const inputOf = (index: number): string => coding.testCases[index]!.input;
    python.setHandler((request) =>
      request.stdin === inputOf(1)
        ? { status: 'internal_error', exitCode: null, stderr: 'worker exploded\n' }
        : correct(request),
    );
    const error = vi.fn();
    h.ctx.logger = { ...silentLogger, error };
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, coding, 'code');
    h.clock.advance(40);
    await grader.whenIdle();

    expect(MAX_GRADING_TRIES).toBe(3);
    // Each try ran the first case, failed on the second and did not go on to the third.
    expect(python.calls.map((c) => c.stdin)).toEqual([0, 1, 0, 1, 0, 1].map(inputOf));
    expect(jobs()).toEqual([
      expect.objectContaining({
        status: 'failed',
        tries: 3,
        error: 'worker exploded',
        finished_at: h.ctx.now(),
      }),
    ]);
    expect(answer(answerId)).toMatchObject({ auto_score: null, score: null });
    const stored = detail(answerId);
    expect(stored.error).toBe('worker exploded');
    expect(stored.cases.map((c) => c.status)).toEqual(['passed', 'internal_error', 'not_run']);
    expect(stored).toMatchObject({
      passedCount: 1,
      totalCount: 3,
      passedWeight: 1,
      totalWeight: 4,
      gradedAt: h.ctx.now(),
    });
    expect(attemptRow(attempt.id)).toMatchObject({
      grading_status: 'needs_review',
      score: 0,
      score_coding: 0,
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![1]).toMatchObject({ answerId, tries: 3, error: 'worker exploded' });
  });

  it('treats a runner that throws like an internal error', async () => {
    const { testId, coding } = await setup(() => {
      throw new Error('PythonPool is closed');
    });
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, coding, 'code');
    await grader.whenIdle();

    expect(python.calls).toHaveLength(3);
    expect(jobs()).toEqual([
      expect.objectContaining({ status: 'failed', tries: 3, error: 'PythonPool is closed' }),
    ]);
    expect(answer(answerId).auto_score).toBeNull();
    expect(detail(answerId)).toMatchObject({ error: 'PythonPool is closed', passedCount: 0, totalCount: 3 });
    expect(detail(answerId).cases.map((c) => [c.status, c.stderr])).toEqual([
      ['internal_error', 'PythonPool is closed'],
      ['not_run', ''],
      ['not_run', ''],
    ]);
    expect(attemptRow(attempt.id).grading_status).toBe('needs_review');

    // A later re-grade, with the runner healthy again, gives the answer its score.
    python.setHandler(correct);
    expect(regradeTest(h.ctx, testId).queuedCodingAnswers).toBe(1);
    await grader.whenIdle();
    expect(answer(answerId).auto_score).toBe(10);
    expect(detail(answerId).error).toBeUndefined();
    expect(jobs()).toEqual([expect.objectContaining({ status: 'done', tries: 1 })]);
    expect(attemptRow(attempt.id)).toMatchObject({ grading_status: 'complete', score: 10 });
  });

  it('drops the result of a run that was in flight when the attempt was reopened', async () => {
    const started = deferred();
    const gate = deferred();
    const { testId, coding } = await setup(async (request) => {
      started.resolve();
      await gate.promise;
      return correct(request);
    });
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, coding, 'code');
    await started.promise;
    expect(jobs()).toEqual([expect.objectContaining({ status: 'running', tries: 1 })]);

    // What the reopen action does: back to in progress, grading wiped.
    h.ctx.db
      .prepare(
        "UPDATE attempts SET status = 'in_progress', submit_reason = NULL, submitted_at = NULL WHERE id = ?",
      )
      .run(attempt.id);
    resetAttemptGrading(h.ctx, attempt.id);
    gate.resolve();
    await grader.whenIdle();

    expect(answer(answerId)).toMatchObject({ auto_score: null, grading_detail: null });
    expect(jobs()).toEqual([]);
    expect(attemptRow(attempt.id)).toMatchObject({
      status: 'in_progress',
      score: null,
      grading_status: 'pending',
    });
    // The abandoned run did not go on to the remaining cases.
    expect(python.calls).toHaveLength(1);
  });

  it('drops the result of a run that was in flight when the attempt was deleted', async () => {
    const started = deferred();
    const gate = deferred();
    const { testId, coding } = await setup(async (request) => {
      started.resolve();
      await gate.promise;
      return correct(request);
    });
    const error = vi.fn();
    h.ctx.logger = { ...silentLogger, error };
    const grader = h.startGrader();
    const { attempt } = submitCode(testId, coding, 'code');
    await started.promise;
    h.ctx.db.prepare('DELETE FROM attempts WHERE id = ?').run(attempt.id);
    gate.resolve();
    await grader.whenIdle();

    expect(jobs()).toEqual([]);
    expect(listAnswerRows(h.ctx.db, attempt.id)).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it('drops the stale result after a re-grade and grades again with the current test cases', async () => {
    const firstStarted = deferred();
    const firstGate = deferred();
    const secondStarted = deferred();
    const secondGate = deferred();
    let call = 0;
    const { testId, coding } = await setup(async (request) => {
      call += 1;
      if (call === 1) {
        firstStarted.resolve();
        await firstGate.promise;
      } else if (call === 2) {
        secondStarted.resolve();
        await secondGate.promise;
      }
      return correct(request);
    });
    const grader = h.startGrader();
    const { attempt, answerId } = submitCode(testId, coding, 'code');
    await firstStarted.promise;

    // The admin fixes the expected outputs (the candidate's sums are now wrong) and re-grades mid-run.
    h.ctx.db
      .prepare("UPDATE test_cases SET expected_output = 'changed\n' WHERE question_id = ?")
      .run(coding.id);
    expect(regradeTest(h.ctx, testId)).toEqual({ rescoredMcqAnswers: 2, queuedCodingAnswers: 1 });
    expect(jobs()).toEqual([expect.objectContaining({ answer_id: answerId, status: 'queued', tries: 0 })]);

    // The old run finishes: against the old expected outputs it would have scored full marks.
    firstGate.resolve();
    await secondStarted.promise;
    expect(answer(answerId)).toMatchObject({ auto_score: null, grading_detail: null });
    expect(jobs()).toEqual([expect.objectContaining({ status: 'running', tries: 1 })]);
    expect(attemptRow(attempt.id).grading_status).toBe('pending');

    secondGate.resolve();
    await grader.whenIdle();
    expect(answer(answerId).auto_score).toBe(0);
    expect(detail(answerId).cases.map((c) => c.status)).toEqual([
      'wrong_answer',
      'wrong_answer',
      'wrong_answer',
    ]);
    expect(jobs()).toEqual([expect.objectContaining({ status: 'done', tries: 1 })]);
    expect(attemptRow(attempt.id)).toMatchObject({ grading_status: 'complete', score: 0 });
    // One abandoned call of the old run plus the three cases of the fresh job.
    expect(python.calls).toHaveLength(4);
  });

  it('is not fooled when the replacement job reuses the id of the job it had claimed', async () => {
    // With two workers the fresh job is claimed while the old run is still in flight, so the row alone
    // (same id, running, tries 1, same answer) looks exactly like the old claim.
    const gates = [deferred(), deferred()];
    const startedSignals = [deferred(), deferred()];
    let call = 0;
    const { testId, coding } = await setup(async (request) => {
      const index = call;
      call += 1;
      if (index < 2) {
        startedSignals[index]!.resolve();
        await gates[index]!.promise;
      }
      return correct(request);
    }, 2);
    const grader = h.startGrader();
    const { answerId } = submitCode(testId, coding, 'code');
    await startedSignals[0]!.promise;
    const oldJobId = jobs()[0]!.id;

    h.ctx.db
      .prepare("UPDATE test_cases SET expected_output = 'changed\n' WHERE question_id = ?")
      .run(coding.id);
    regradeTest(h.ctx, testId);
    await startedSignals[1]!.promise;
    expect(jobs()).toEqual([
      expect.objectContaining({ id: oldJobId, answer_id: answerId, status: 'running', tries: 1 }),
    ]);

    gates[0]!.resolve();
    await settle();
    // The old run is over and wrote nothing; the job still belongs to the fresh run.
    expect(answer(answerId)).toMatchObject({ auto_score: null, grading_detail: null });
    expect(jobs()).toEqual([expect.objectContaining({ id: oldJobId, status: 'running', tries: 1 })]);
    expect(python.calls).toHaveLength(2);

    gates[1]!.resolve();
    await grader.whenIdle();
    expect(answer(answerId).auto_score).toBe(0);
    expect(jobs()).toEqual([expect.objectContaining({ status: 'done' })]);
  });

  it('does not write an old run into another answer whose new job reuses the job id', async () => {
    const gates = [deferred(), deferred()];
    const startedSignals = [deferred(), deferred()];
    let call = 0;
    const { testId, coding } = await setup(async (request) => {
      const index = call;
      call += 1;
      if (index < 2) {
        startedSignals[index]!.resolve();
        await gates[index]!.promise;
      }
      return correct(request);
    }, 2);
    const grader = h.startGrader();
    const reopened = submitCode(testId, coding, 'first');
    await startedSignals[0]!.promise;
    const reusedId = jobs()[0]!.id;

    h.ctx.db
      .prepare(
        "UPDATE attempts SET status = 'in_progress', submit_reason = NULL, submitted_at = NULL WHERE id = ?",
      )
      .run(reopened.attempt.id);
    resetAttemptGrading(h.ctx, reopened.attempt.id);
    const other = submitCode(testId, coding, 'second');
    await startedSignals[1]!.promise;
    expect(jobs()).toEqual([
      expect.objectContaining({ id: reusedId, answer_id: other.answerId, status: 'running', tries: 1 }),
    ]);

    gates[0]!.resolve();
    await settle();
    expect(answer(reopened.answerId)).toMatchObject({ auto_score: null, grading_detail: null });
    expect(answer(other.answerId).auto_score).toBeNull();
    expect(jobs()).toEqual([expect.objectContaining({ id: reusedId, status: 'running' })]);

    gates[1]!.resolve();
    await grader.whenIdle();
    expect(answer(other.answerId).auto_score).toBe(10);
    expect(answer(reopened.answerId).auto_score).toBeNull();
    expect(attemptRow(reopened.attempt.id)).toMatchObject({ status: 'in_progress', score: null });
    expect(attemptRow(other.attempt.id)).toMatchObject({ grading_status: 'complete', score: 10 });
  });

  it('puts jobs a previous process left running back in the queue and works through them at start', async () => {
    const { testId, coding } = await setup();
    const interrupted = submitCode(testId, coding, 'interrupted');
    const waiting = submitCode(testId, coding, 'waiting');
    // The state a crash leaves behind: one job claimed and never finished, one still queued.
    h.ctx.db
      .prepare("UPDATE grading_jobs SET status = 'running', tries = 1, started_at = ? WHERE answer_id = ?")
      .run(h.ctx.now(), interrupted.answerId);

    const grader = h.startGrader();
    expect(jobs().map((j) => [j.status, j.tries])).toEqual([
      ['queued', 1],
      ['queued', 0],
    ]);
    // Nobody kicked the grader: it starts on what is waiting by itself.
    await grader.whenIdle();

    expect(jobs().map((j) => [j.status, j.tries])).toEqual([
      ['done', 2],
      ['done', 1],
    ]);
    expect(answer(interrupted.answerId).auto_score).toBe(10);
    expect(answer(waiting.answerId).auto_score).toBe(10);
  });

  it('gives up on a job that was running each time the server stopped, instead of running it at every start', async () => {
    const { testId, coding } = await setup();
    const poison = submitCode(testId, coding, 'poison');
    const waiting = submitCode(testId, coding, 'waiting');
    // Claimed for the last allowed try, and the process died again before any outcome was stored.
    h.ctx.db
      .prepare("UPDATE grading_jobs SET status = 'running', tries = ?, started_at = ? WHERE answer_id = ?")
      .run(MAX_GRADING_TRIES, h.ctx.now(), poison.answerId);

    const grader = h.startGrader();
    await grader.whenIdle();

    expect(jobs().map((j) => [j.status, j.tries])).toEqual([
      ['failed', MAX_GRADING_TRIES],
      ['done', 1],
    ]);
    // Not scored 0: it shows up for an admin to mark or to grade again.
    expect(answer(poison.answerId).auto_score).toBeNull();
    expect(JSON.parse(answer(poison.answerId).grading_detail!)).toMatchObject({
      error: INTERRUPTED_MESSAGE,
      cases: [],
    });
    expect(attemptRow(poison.attempt.id).grading_status).toBe('needs_review');
    expect(answer(waiting.answerId).auto_score).toBe(10);
  });

  it('never runs more answers at once than graderConcurrency', async () => {
    let inFlight = 0;
    let most = 0;
    const { testId, coding } = await setup(async (request) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 3));
      inFlight -= 1;
      return correct(request);
    }, 2);
    const grader = h.startGrader();
    const submitted = Array.from({ length: 6 }, (_, i) => submitCode(testId, coding, `answer ${i}`));
    await grader.whenIdle();

    expect(most).toBe(2);
    expect(jobs().map((j) => j.status)).toEqual(Array(6).fill('done'));
    for (const s of submitted) expect(answer(s.answerId).auto_score).toBe(10);
    expect(python.calls).toHaveLength(18);
  });

  it('takes the oldest job first', async () => {
    const { testId, coding } = await setup();
    const codes = ['first', 'second', 'third'];
    for (const code of codes) submitCode(testId, coding, code);
    await h.startGrader().whenIdle();
    expect(python.calls.map((c) => c.code)).toEqual(codes.flatMap((code) => [code, code, code]));
  });

  it('only schedules work when kicked: no database access until a later tick', async () => {
    const { testId, coding } = await setup();
    const grader = h.startGrader();
    await grader.whenIdle();
    // Queue a job without waking the grader.
    const kick = h.ctx.kickGrader;
    h.ctx.kickGrader = () => {};
    const { answerId } = submitCode(testId, coding, 'code');
    h.ctx.kickGrader = kick;

    const prepare = vi.spyOn(h.ctx.db, 'prepare');
    try {
      kick();
      kick();
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
    }
    expect(jobs()).toEqual([expect.objectContaining({ answer_id: answerId, status: 'queued', tries: 0 })]);

    // No whenIdle() here (it would wake the loop itself): the kick alone must get the job graded.
    await settle();
    expect(jobs()).toEqual([expect.objectContaining({ answer_id: answerId, status: 'done', tries: 1 })]);
    expect(answer(answerId).auto_score).toBe(10);
  });

  it('whenIdle resolves at once when there is nothing to do', async () => {
    await setup();
    const grader = h.startGrader();
    await grader.whenIdle();
    await grader.whenIdle();
    expect(python.calls).toHaveLength(0);
  });

  it('stop waits for the running job, claims nothing more, and a new grader continues later', async () => {
    const started = deferred();
    const gate = deferred();
    let blockFirst = true;
    const { testId, coding } = await setup(async (request) => {
      if (blockFirst) {
        blockFirst = false;
        started.resolve();
        await gate.promise;
      }
      return correct(request);
    });
    const grader = h.startGrader();
    const running = submitCode(testId, coding, 'running');
    const queued = submitCode(testId, coding, 'queued');
    await started.promise;

    let stopped = false;
    const stopping = grader.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(stopped).toBe(false);
    gate.resolve();
    await stopping;

    // The running job finished all of its cases and was stored; the queued one was left alone.
    expect(answer(running.answerId).auto_score).toBe(10);
    expect(jobs().map((j) => j.status)).toEqual(['done', 'queued']);
    expect(python.calls.map((c) => c.code)).toEqual(['running', 'running', 'running']);
    h.ctx.kickGrader();
    await settle();
    expect(jobs().map((j) => j.status)).toEqual(['done', 'queued']);
    await grader.whenIdle();

    const next = startGrader(h.ctx);
    try {
      await next.whenIdle();
      expect(jobs().map((j) => j.status)).toEqual(['done', 'done']);
      expect(answer(queued.answerId).auto_score).toBe(10);
    } finally {
      await next.stop();
    }
  });
});
