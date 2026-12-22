import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAttemptRow, listAnswerRows } from '../../db/queries';
import { silentLogger } from '../../lib/logger';
import type { PythonRunner } from '../../sandbox/pool';
import {
  createHarness,
  FakePython,
  realPython,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedSampleQuestions,
  seedTest,
  type Harness,
} from '../../testing';
import { LIMITS, PYTHON } from '../../../shared/constants';
import type { RunResult } from '../../../shared/types';
import { finalizeAttempt } from '../lifecycle';

describe('POST /api/admin/python/run', () => {
  let h: Harness;
  afterEach(async () => {
    await h.close();
  });

  async function harness(python: PythonRunner = new FakePython()): Promise<void> {
    h = await createHarness({ python });
  }

  it('requires an admin session', async () => {
    const python = new FakePython();
    await harness(python);
    const res = await h.anon.post('/api/admin/python/run').send({ code: 'print(1)', inputs: [''] });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
    expect(python.calls).toHaveLength(0);
  });

  it('rejects invalid bodies with validation_error and runs nothing', async () => {
    const python = new FakePython();
    await harness(python);
    const bad: [string, unknown, string][] = [
      ['no body', {}, 'code'],
      ['no inputs', { code: 'print(1)' }, 'inputs'],
      ['empty inputs', { code: 'print(1)', inputs: [] }, 'inputs'],
      ['too many inputs', { code: 'print(1)', inputs: Array(LIMITS.maxTestCases + 1).fill('') }, 'inputs'],
      ['input is not a string', { code: 'print(1)', inputs: [5] }, 'inputs.0'],
      ['code too large', { code: 'x'.repeat(LIMITS.codeMaxBytes + 1), inputs: [''] }, 'code'],
      [
        'time limit too short',
        { code: 'print(1)', inputs: [''], timeLimitMs: PYTHON.minTimeLimitMs - 1 },
        'timeLimitMs',
      ],
      [
        'time limit too long',
        { code: 'print(1)', inputs: [''], timeLimitMs: PYTHON.maxTimeLimitMs + 1 },
        'timeLimitMs',
      ],
    ];
    for (const [name, body, path] of bad) {
      const res = await h.agent.post('/api/admin/python/run').send(body as object);
      expect(res.status, name).toBe(400);
      expect(res.body.error.code, name).toBe('validation_error');
      expect(res.body.error.details.issues[0].path, name).toBe(path);
    }
    expect(python.calls).toHaveLength(0);
  });

  it('stops running inputs once one request has used its total time budget', async () => {
    const each = PYTHON.maxGradingMsPerAnswer / 2;
    const python = new FakePython(() => ({ stdout: 'x', timeMs: each }));
    await harness(python);

    const res = await h.agent
      .post('/api/admin/python/run')
      .send({ code: 'pass', inputs: ['1', '2', '3', '4', '5'] });
    expect(res.status).toBe(200);
    const results = res.body.results as RunResult[];
    // The budget is spent after the third run (3 × half the budget is the first total above it).
    expect(results.map((r) => r.status)).toEqual(['ok', 'ok', 'ok', 'timeout', 'timeout']);
    expect(python.calls).toHaveLength(3);
    expect(results[3]).toMatchObject({ stdout: '', timeMs: 0, exitCode: null });
    expect(results[3]!.stderr).toMatch(/^Not run: /);
  });

  it('runs the code once per input, one at a time, and returns the results in input order', async () => {
    let inFlight = 0;
    let most = 0;
    const python = new FakePython(async (request) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      // Later inputs finish faster: any parallelism or reordering would show.
      await new Promise((resolve) => setTimeout(resolve, request.stdin === 'a\n' ? 15 : 1));
      inFlight -= 1;
      return { stdout: `out:${request.stdin}`, timeMs: 7 };
    });
    await harness(python);

    const res = await h.agent
      .post('/api/admin/python/run')
      .send({ code: 'print(input())', inputs: ['a\n', 'b\r\nb2', ''] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      results: ['a\n', 'b\nb2', ''].map((stdin) => ({
        status: 'ok',
        exitCode: 0,
        stdout: `out:${stdin}`,
        stderr: '',
        timeMs: 7,
        outputTruncated: false,
      })),
    });
    expect(most).toBe(1);
    expect(python.calls).toEqual(
      ['a\n', 'b\nb2', ''].map((stdin) => ({
        code: 'print(input())',
        stdin,
        timeLimitMs: PYTHON.defaultTimeLimitMs,
        maxOutputBytes: PYTHON.maxOutputBytes,
      })),
    );
  });

  it('passes a custom time limit and reports failed runs as they are', async () => {
    const python = new FakePython((request) =>
      request.stdin === 'boom'
        ? { status: 'runtime_error', exitCode: 1, stdout: 'partial', stderr: 'Traceback…\nValueError: boom' }
        : { status: 'timeout', exitCode: null, timeMs: 2000 },
    );
    await harness(python);
    const res = await h.agent
      .post('/api/admin/python/run')
      .send({ code: 'x', inputs: ['boom', 'slow'], timeLimitMs: 2000 });
    expect(res.status).toBe(200);
    expect(res.body.results).toEqual([
      {
        status: 'runtime_error',
        exitCode: 1,
        stdout: 'partial',
        stderr: 'Traceback…\nValueError: boom',
        timeMs: 1,
        outputTruncated: false,
      },
      { status: 'timeout', exitCode: null, stdout: '', stderr: '', timeMs: 2000, outputTruncated: false },
    ]);
    expect(python.calls.map((c) => c.timeLimitMs)).toEqual([2000, 2000]);
  });

  it('returns output complete up to the size a test case can store and cuts only beyond it', async () => {
    const max = LIMITS.testCaseOutputMaxChars;
    const outputs: Record<string, Partial<RunResult>> = {
      exact: { stdout: 'o'.repeat(max) },
      over: { stdout: `${'o'.repeat(max)}tail` },
      noisy: { stdout: 'fine', stderr: `${'e'.repeat(max)}tail` },
    };
    await harness(new FakePython((request) => outputs[request.stdin!]!));
    const res = await h.agent
      .post('/api/admin/python/run')
      .send({ code: 'x', inputs: ['exact', 'over', 'noisy'] });
    expect(res.status).toBe(200);
    const [exact, over, noisy] = res.body.results as RunResult[];
    expect(exact!.stdout).toBe('o'.repeat(max));
    expect(exact!.outputTruncated).toBe(false);
    expect(over!.stdout).toBe('o'.repeat(max));
    expect(over!.outputTruncated).toBe(true);
    expect(noisy!.stdout).toBe('fine');
    expect(noisy!.stderr).toBe('e'.repeat(max));
    expect(noisy!.outputTruncated).toBe(true);
  });

  it('reports a runner failure for that input and carries on with the next one', async () => {
    const python = new FakePython((request) => {
      if (request.stdin === 'first') throw new Error('PythonPool is closed');
      return { stdout: 'ok' };
    });
    await harness(python);
    const error = vi.fn();
    h.ctx.logger = { ...silentLogger, error };
    const res = await h.agent.post('/api/admin/python/run').send({ code: 'x', inputs: ['first', 'second'] });
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({
      status: 'internal_error',
      exitCode: null,
      stdout: '',
      outputTruncated: false,
    });
    expect(res.body.results[0].stderr).toContain('could not run this code');
    expect(res.body.results[1]).toMatchObject({ status: 'ok', stdout: 'ok' });
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![1]).toMatchObject({ error: 'PythonPool is closed' });
  });

  it('runs a reference solution in the real sandbox', async () => {
    await harness(realPython());
    const code =
      'import sys\nnums = [int(x) for x in sys.stdin.read().split()]\nprint(sum(nums))\nif not nums:\n    raise SystemExit(2)\n';
    const res = await h.agent
      .post('/api/admin/python/run')
      .send({ code, inputs: ['1 2 3\n', '40\n2\n', ''] });
    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(3);
    expect(res.body.results[0]).toMatchObject({
      status: 'ok',
      exitCode: 0,
      stdout: '6\n',
      stderr: '',
      outputTruncated: false,
    });
    expect(res.body.results[1]).toMatchObject({ status: 'ok', exitCode: 0, stdout: '42\n' });
    expect(res.body.results[2]).toMatchObject({ status: 'runtime_error', exitCode: 2, stdout: '0\n' });
  });
});

describe('POST /api/admin/tests/:id/regrade', () => {
  let h: Harness;
  afterEach(async () => {
    await h.close();
  });

  /** One submitted attempt: the single-choice MCQ answered correctly, working code for the coding question. */
  async function submittedAttempt() {
    const python = new FakePython((request) => ({
      stdout: `${(request.stdin ?? '')
        .trim()
        .split(/\s+/)
        .map(Number)
        .reduce((a, b) => a + b, 0)}\n`,
    }));
    h = await createHarness({ python });
    const grader = h.startGrader();
    const testId = seedTest(h.ctx).id;
    const [single, , , coding] = seedSampleQuestions(h.ctx, testId);
    if (single?.type !== 'mcq' || coding?.type !== 'coding') throw new Error('unexpected sample questions');
    const { attempt } = seedAttempt(h.ctx, seedCandidate(h.ctx, testId));
    seedAnswer(h.ctx, attempt.id, single.id, {
      type: 'mcq',
      selectedOptionIds: single.config.correctOptionIds,
    });
    seedAnswer(h.ctx, attempt.id, coding.id, {
      type: 'coding',
      code: 'print(sum(map(int, input().split())))',
    });
    expect(finalizeAttempt(h.ctx, attempt.id, 'candidate')).toBe(true);
    await grader.whenIdle();
    expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({ score: 12, grading_status: 'complete' });
    return { testId, single, coding, attempt, grader, python };
  }

  function auditRows() {
    return h.ctx.db.prepare("SELECT * FROM audit_log WHERE action = 'test.regrade'").all() as {
      admin_id: number;
      entity_type: string;
      entity_id: number;
      detail: string;
      created_at: number;
    }[];
  }

  it('requires an admin session', async () => {
    const { testId, single, attempt } = await submittedAttempt();
    h.ctx.db.prepare('UPDATE questions SET marks = 4 WHERE id = ?').run(single.id);
    const res = await h.anon.post(`/api/admin/tests/${testId}/regrade`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
    expect(getAttemptRow(h.ctx.db, attempt.id)!.score).toBe(12);
    expect(auditRows()).toEqual([]);
  });

  it('refuses a cross-site request', async () => {
    const { testId } = await submittedAttempt();
    const res = await h.agent
      .post(`/api/admin/tests/${testId}/regrade`)
      .set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(auditRows()).toEqual([]);
  });

  it('answers 404 for a test that does not exist or an id that is not a number', async () => {
    await submittedAttempt();
    for (const id of ['9999', 'abc', '0']) {
      const res = await h.agent.post(`/api/admin/tests/${id}/regrade`);
      expect(res.status, id).toBe(404);
      expect(res.body.error, id).toMatchObject({ code: 'not_found', message: 'Test not found' });
    }
    expect(auditRows()).toEqual([]);
  });

  it('re-scores MCQ answers, re-queues coding answers, reports the counts and writes the audit log', async () => {
    const { testId, single, coding, attempt, grader, python } = await submittedAttempt();
    // The MCQ is now worth 4 marks and the last test case expects something else.
    h.ctx.db.prepare('UPDATE questions SET marks = 4 WHERE id = ?').run(single.id);
    h.ctx.db
      .prepare("UPDATE test_cases SET expected_output = 'never\n' WHERE id = ?")
      .run(coding.testCases[2]!.id);
    const callsBefore = python.calls.length;
    h.clock.advance(60_000);

    const res = await h.agent.post(`/api/admin/tests/${testId}/regrade`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ rescoredMcqAnswers: 2, queuedCodingAnswers: 1 });

    const byQuestion = new Map(listAnswerRows(h.ctx.db, attempt.id).map((a) => [a.question_id, a]));
    expect(byQuestion.get(single.id)!.auto_score).toBe(4);
    await grader.whenIdle();
    expect(python.calls.length - callsBefore).toBe(3);
    const regraded = new Map(listAnswerRows(h.ctx.db, attempt.id).map((a) => [a.question_id, a]));
    // Weights 1 + 1 pass, the weight-2 case no longer does: half of 10 marks.
    expect(regraded.get(coding.id)!.auto_score).toBe(5);
    expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
      score: 9,
      max_score: 22,
      grading_status: 'complete',
    });

    expect(auditRows()).toEqual([
      expect.objectContaining({
        admin_id: h.admin.id,
        entity_type: 'test',
        entity_id: testId,
        detail: JSON.stringify({ rescoredMcqAnswers: 2, queuedCodingAnswers: 1 }),
        created_at: h.ctx.now(),
      }),
    ]);
  });

  it('works on a test without attempts', async () => {
    h = await createHarness();
    const testId = seedTest(h.ctx).id;
    seedSampleQuestions(h.ctx, testId);
    const res = await h.agent.post(`/api/admin/tests/${testId}/regrade`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ rescoredMcqAnswers: 0, queuedCodingAnswers: 0 });
    expect(auditRows()).toHaveLength(1);
  });
});
