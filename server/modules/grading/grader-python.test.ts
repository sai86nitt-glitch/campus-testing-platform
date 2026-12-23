/**
 * End-to-end grading with the real Python sandbox: finalise → queue → run in WASM CPython → score.
 * Queue and retry logic is covered with a fake runner in grader.test.ts; this file is about what real
 * programs do.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerGradingDetail, getAttemptRow } from '../../db/queries';
import type { AnswerRow } from '../../db/rows';
import {
  createHarness,
  realPython,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedQuestion,
  seedTest,
  type Harness,
} from '../../testing';
import type { CodingGradingDetail, CodingQuestion } from '../../../shared/types';
import { finalizeAttempt } from '../lifecycle';
import type { GraderHandle } from './index';

describe('grading real Python programs', () => {
  let h: Harness;
  let grader: GraderHandle;
  let testId: number;
  let sumQuestion: CodingQuestion;
  let linesQuestion: CodingQuestion;
  let fastQuestion: CodingQuestion;

  beforeAll(async () => {
    h = await createHarness({ python: realPython(), config: { graderConcurrency: 2 } });
    grader = h.startGrader();
    testId = seedTest(h.ctx).id;
    sumQuestion = seedQuestion(h.ctx, testId, {
      type: 'coding',
      title: 'Sum of two numbers',
      body: 'Read two integers and print their sum.',
      marks: 10,
      starterCode: 'a, b = map(int, input().split())\n',
      timeLimitMs: 10_000,
      testCases: [
        { input: '1 2\n', expectedOutput: '3\n', isSample: true },
        { input: '10 -4\n', expectedOutput: '6\n', isSample: false },
        { input: '1000000 2000000\n', expectedOutput: '3000000', isSample: false, weight: 2 },
      ],
    }) as CodingQuestion;
    linesQuestion = seedQuestion(h.ctx, testId, {
      type: 'coding',
      title: 'Reverse the lines',
      body: 'The first line is n; print the next n lines in reverse order, upper-cased.',
      marks: 6,
      timeLimitMs: 10_000,
      testCases: [
        { input: '3\nalpha\nbeta\ngamma\n', expectedOutput: 'GAMMA\nBETA\nALPHA\n', isSample: true },
        { input: '1\nnaïve café\n', expectedOutput: 'NAÏVE CAFÉ\n', isSample: false },
      ],
    }) as CodingQuestion;
    fastQuestion = seedQuestion(h.ctx, testId, {
      type: 'coding',
      title: 'One-second limit',
      body: 'Print ok.',
      marks: 4,
      timeLimitMs: 1000,
      testCases: [{ input: '', expectedOutput: 'ok\n', isSample: false }],
    }) as CodingQuestion;
  });

  afterAll(async () => {
    await h.close();
  });

  /** A new candidate submits `code` for `question`; resolves with the graded answer. */
  async function grade(
    question: CodingQuestion,
    code: string,
  ): Promise<{ answer: AnswerRow; detail: CodingGradingDetail; attemptId: number }> {
    const { attempt } = seedAttempt(h.ctx, seedCandidate(h.ctx, testId));
    const answerId = seedAnswer(h.ctx, attempt.id, question.id, { type: 'coding', code });
    expect(finalizeAttempt(h.ctx, attempt.id, 'candidate')).toBe(true);
    await grader.whenIdle();
    const answer = h.ctx.db.prepare('SELECT * FROM answers WHERE id = ?').get(answerId) as AnswerRow;
    const detail = answerGradingDetail(answer);
    if (!detail) throw new Error('the answer was not graded');
    return { answer, detail, attemptId: attempt.id };
  }

  it('gives full marks to a correct solution', async () => {
    const { answer, detail, attemptId } = await grade(
      sumQuestion,
      'a, b = map(int, input().split())\nprint(a + b)\n',
    );
    expect(detail.cases.map((c) => c.status)).toEqual(['passed', 'passed', 'passed']);
    expect(detail.cases.map((c) => c.stdout)).toEqual(['3\n', '6\n', '3000000\n']);
    expect(detail.cases.every((c) => c.stderr === '' && c.timeMs >= 0)).toBe(true);
    expect(detail).toMatchObject({ passedCount: 3, totalCount: 3, passedWeight: 4, totalWeight: 4 });
    expect(answer.auto_score).toBe(10);
    expect(getAttemptRow(h.ctx.db, attemptId)).toMatchObject({
      grading_status: 'complete',
      score: 10,
      score_coding: 10,
      max_coding: 20,
    });
  });

  it('marks wrong output as wrong_answer and gives partial credit by weight', async () => {
    // Correct only when both numbers are positive and small: passes the first case (weight 1 of 4).
    const code = 'a, b = map(int, input().split())\nprint(a + b if 0 < b < 100 else a - b)\n';
    const { answer, detail } = await grade(sumQuestion, code);
    expect(detail.cases.map((c) => c.status)).toEqual(['passed', 'wrong_answer', 'wrong_answer']);
    expect(detail.cases[1]!.stdout).toBe('14\n');
    expect(answer.auto_score).toBe(2.5);
  });

  it('reports an exception as runtime_error with the traceback in stderr', async () => {
    const { answer, detail, attemptId } = await grade(
      sumQuestion,
      'a, b = map(int, input().split())\nprint("before")\nprint(a // (b - b))\n',
    );
    expect(detail.cases.map((c) => c.status)).toEqual(['runtime_error', 'runtime_error', 'runtime_error']);
    expect(detail.cases[0]!.stdout).toBe('before\n');
    expect(detail.cases[0]!.stderr).toContain('Traceback (most recent call last)');
    expect(detail.cases[0]!.stderr).toContain('ZeroDivisionError');
    expect(detail.cases[0]!.stderr).toContain('line 3');
    expect(answer.auto_score).toBe(0);
    expect(detail.error).toBeUndefined();
    expect(getAttemptRow(h.ctx.db, attemptId)!.grading_status).toBe('complete');
  });

  it('stops an endless loop at the time limit of the question and reports timeout', async () => {
    const { answer, detail, attemptId } = await grade(fastQuestion, 'print("ok")\nwhile True:\n    pass\n');
    expect(detail.cases.map((c) => c.status)).toEqual(['timeout']);
    expect(detail.cases[0]!.stdout).toBe('ok\n');
    expect(detail.cases[0]!.timeMs).toBeGreaterThanOrEqual(900);
    expect(detail.cases[0]!.timeMs).toBeLessThan(5000);
    expect(answer.auto_score).toBe(0);
    expect(getAttemptRow(h.ctx.db, attemptId)!.grading_status).toBe('complete');

    // The sandbox recovers: the same question still accepts a correct program afterwards.
    const ok = await grade(fastQuestion, 'print("ok")\n');
    expect(ok.detail.cases.map((c) => c.status)).toEqual(['passed']);
    expect(ok.answer.auto_score).toBe(4);
  });

  it('feeds each test case to the program on standard input', async () => {
    const code = [
      'import sys',
      'n = int(sys.stdin.readline())',
      'lines = [sys.stdin.readline().rstrip("\\n") for _ in range(n)]',
      'for line in reversed(lines):',
      '    print(line.upper())',
      'assert sys.stdin.read() == ""',
      '',
    ].join('\n');
    const { answer, detail } = await grade(linesQuestion, code);
    expect(detail.cases.map((c) => c.status)).toEqual(['passed', 'passed']);
    expect(detail.cases[0]!.stdout).toBe('GAMMA\nBETA\nALPHA\n');
    expect(detail.cases[1]!.stdout).toBe('NAÏVE CAFÉ\n');
    expect(answer.auto_score).toBe(6);
  });

  it('accepts output that differs from the expected output only in trailing whitespace', async () => {
    const code = 'a, b = map(int, input().split())\nprint(str(a + b) + "   ", end="\\r\\n\\n\\n")\n';
    const { answer, detail } = await grade(sumQuestion, code);
    expect(detail.cases.map((c) => c.status)).toEqual(['passed', 'passed', 'passed']);
    expect(answer.auto_score).toBe(10);
  });
});
