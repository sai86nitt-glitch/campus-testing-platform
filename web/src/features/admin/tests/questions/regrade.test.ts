import { describe, expect, it } from 'vitest';
import type { RunResult } from '../../../../../../shared/types';
import { judge } from './referenceRun';
import { compareScores, gradingProgress } from './regrade';
import { describeChanges } from './RegradePanel';
import { results } from './testData';

describe('compareScores', () => {
  it('compares only attempts submitted before the re-grade', () => {
    const before = results([
      { id: 1, score: 4 },
      { id: 2, score: 4 },
      { id: 3, score: 4 },
      { id: 4, score: 4 },
      { id: 5, score: null, status: 'in_progress' },
    ]);
    const after = results([
      { id: 1, score: 6 },
      { id: 2, score: 1 },
      { id: 3, score: 4, maxScore: 12 },
      { id: 4, score: 4 },
      { id: 5, score: 9 },
      { id: 6, score: 9 },
    ]);
    const changes = compareScores(before, after);
    expect(changes).toEqual({ compared: 4, raised: 1, lowered: 1, maximumOnly: 1 });
    expect(describeChanges(changes)).toBe(
      '2 of 4 candidates have a new score: 1 higher, 1 lower. The maximum score changed.',
    );
  });

  it('says when nothing changed', () => {
    const same = results([{ id: 1, score: 4 }]);
    expect(describeChanges(compareScores(same, same))).toBe('No score changed (1 candidate compared).');
  });
});

it('waits for submitted attempts with code still to run', () => {
  const now = results([
    { id: 1, score: 1, gradingStatus: 'pending' },
    { id: 2, score: 1, gradingStatus: 'needs_review' },
    { id: 3, score: null, status: 'in_progress', gradingStatus: 'pending' },
  ]);
  expect(gradingProgress(now)).toEqual({ submitted: 2, waiting: 1 });
});

describe('judge', () => {
  const run = (change: Partial<RunResult>): RunResult => ({
    status: 'ok',
    exitCode: 0,
    stdout: '4\n',
    stderr: '',
    timeMs: 1,
    outputTruncated: false,
    ...change,
  });
  it('separates a missing expected output from a wrong one', () => {
    expect(judge(run({}), '4')).toBe('passed');
    expect(judge(run({}), '5')).toBe('wrong_answer');
    expect(judge(run({}), ' \n')).toBe('missing');
    expect(judge(run({ stdout: '' }), '')).toBe('passed');
  });
  it('does not pass a failed or cut run, whatever it printed', () => {
    expect(judge(run({ status: 'timeout' }), '4')).toBe('timeout');
    expect(judge(run({ outputTruncated: true }), '4')).toBe('output_limit');
  });
});
