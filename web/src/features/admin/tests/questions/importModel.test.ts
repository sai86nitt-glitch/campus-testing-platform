import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../../../../../shared/constants';
import type { ImportedQuestion, QuestionImportPreview, RunResult } from '../../../../../../shared/types';
import { ApiError } from '../../../../lib/api';
import { buildRow, canImport, importFieldErrors, overLimit, runTasks, skippedRows } from './importModel';

const ran = (stdout: string, change: Partial<RunResult> = {}): RunResult => ({
  status: 'ok',
  exitCode: 0,
  stdout,
  stderr: '',
  timeMs: 5,
  outputTruncated: false,
  ...change,
});

const imported: ImportedQuestion = {
  source: { sheet: 'Coding', row: 4, ref: 'C1' },
  question: {
    type: 'coding',
    title: 'Double',
    body: 'x',
    marks: 5,
    referenceSolution: 'print(1)',
    timeLimitMs: 2000,
    testCases: [
      { input: '1', expectedOutput: '', isSample: true },
      { input: '2', expectedOutput: '4', isSample: false },
      { input: '3', expectedOutput: '', isSample: false },
    ],
  },
  missingExpectedOutputs: [0, 2],
};
const plain: ImportedQuestion = {
  source: { sheet: 'Subjective', row: 2 },
  question: { type: 'subjective', body: 'Why?', marks: 1 },
};

describe('buildRow', () => {
  it('blocks a question until every missing output is generated', () => {
    const before = buildRow(imported, 0, {});
    expect(before.stillMissing).toEqual([1, 3]);
    expect(canImport(before)).toBe(false);

    const half = buildRow(imported, 0, { 0: { 0: ran('2\n') } });
    expect(half.stillMissing).toEqual([3]);

    const done = buildRow(imported, 0, { 0: { 0: ran('2\n'), 2: ran('6  \n\n') } });
    expect(canImport(done)).toBe(true);
    expect(done.generated).toBe(2);
    expect(done.question).toMatchObject({
      testCases: [{ expectedOutput: '2' }, { expectedOutput: '4' }, { expectedOutput: '6' }],
    });
  });

  it('counts a program that prints nothing as a generated output', () => {
    const row = buildRow(imported, 0, { 0: { 0: ran(''), 2: ran('') } });
    expect(canImport(row)).toBe(true);
  });

  it('never uses output of a failed or cut run', () => {
    const row = buildRow(imported, 0, {
      0: {
        0: ran('2', { status: 'runtime_error', exitCode: 1, stderr: 'Traceback\nValueError: no\n' }),
        2: ran('6', { outputTruncated: true }),
      },
    });
    expect(row.stillMissing).toEqual([1, 3]);
    expect(row.problems.map((p) => [p.caseNumber, p.message])).toEqual([
      [1, 'The program ended with an error: ValueError: no'],
      [3, expect.stringMatching(/longer than the 200,000 characters/)],
    ]);
  });

  it('keeps the output of the file when the solution disagrees, and says so', () => {
    const row = buildRow(imported, 0, { 0: { 0: ran('2'), 1: ran('5'), 2: ran('6') } });
    expect(canImport(row)).toBe(true);
    expect(row.question).toMatchObject({ testCases: [{}, { expectedOutput: '4' }, {}] });
    expect(row.problems).toEqual([
      { caseNumber: 2, message: 'The reference solution prints “5”, but the file expects “4”.' },
    ]);
  });
});

describe('runTasks', () => {
  const preview = { questions: [plain, imported] } as unknown as QuestionImportPreview;
  it('runs only missing cases, or all of them, and skips questions without a solution', () => {
    expect(runTasks(preview, 'missing')).toEqual([
      {
        questionIndex: 1,
        code: 'print(1)',
        timeLimitMs: 2000,
        cases: [
          { index: 0, input: '1' },
          { index: 2, input: '3' },
        ],
      },
    ]);
    expect(runTasks(preview, 'all')[0]!.cases).toHaveLength(3);
  });
});

describe('skippedRows', () => {
  it('lists each row once with all its errors, and questions left without outputs', () => {
    const issue = { level: 'error' as const, sheet: 'MCQ', row: 5, column: 'Marks', message: 'Not a number' };
    const skipped = skippedRows(
      [
        issue,
        { ...issue, column: 'Difficulty', message: 'Difficulty must be Easy' },
        { ...issue, row: 6, level: 'warning' },
      ],
      [buildRow(plain, 0, {}), buildRow(imported, 1, {})],
    );
    expect(skipped).toEqual([
      { where: 'MCQ, row 5', reasons: ['Marks: Not a number', 'Difficulty must be Easy'] },
      { where: 'Coding, row 4', reasons: ['“Double”: test cases 1 and 3 have no expected output.'] },
    ]);
  });
});

it('translates server issues to rows of the file', () => {
  const error = new ApiError({
    status: 400,
    code: 'validation_error',
    message: 'Invalid',
    details: { issues: [{ path: 'questions.1.testCases.0.input', message: 'Too long' }] },
  });
  expect(importFieldErrors(error, [buildRow(plain, 0, {}), buildRow(imported, 1, {})])).toEqual([
    'Coding, row 4 (“Double”): Too long',
  ]);
});

it('counts existing questions towards the limit only when adding', () => {
  expect(overLimit(LIMITS.maxQuestionsPerTest - 1, 3, 'append')).toBe(2);
  expect(overLimit(LIMITS.maxQuestionsPerTest - 1, 3, 'replace')).toBe(0);
});
