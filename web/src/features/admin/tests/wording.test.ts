import { describe, expect, it } from 'vitest';
import { testDetail } from './testData';
import { deletionText, testPhase, violationLimitText } from './wording';

describe('testPhase', () => {
  const at = 1_000_000;
  const published = (startsAt: number | null, endsAt: number | null) =>
    testPhase({ status: 'published', startsAt, endsAt }, at);

  it('lets the window decide only for a published test', () => {
    expect(testPhase({ status: 'draft', startsAt: null, endsAt: at - 1 }, at)).toBe('draft');
    expect(testPhase({ status: 'closed', startsAt: null, endsAt: null }, at)).toBe('closed');
    expect(published(null, null)).toBe('open');
    expect(published(at + 1, null)).toBe('scheduled');
    expect(published(null, at - 1)).toBe('ended');
  });

  it('counts both ends of the window as inside, like the server', () => {
    expect(published(at, null)).toBe('open');
    expect(published(null, at)).toBe('open');
  });
});

describe('deletionText', () => {
  it('counts everything that goes with the test', () => {
    const text = deletionText(testDetail({ candidateCount: 1200, startedCount: 1 }));
    expect(text).toContain('5 questions, 1,200 candidates with their personal links and 1 attempt');
    expect(text).toContain('cannot be undone');
  });

  it('leaves out what the test does not have', () => {
    expect(deletionText(testDetail())).toBe('This also deletes 5 questions. This cannot be undone.');
    const empty = testDetail({ questionCounts: { mcq: 0, subjective: 0, coding: 0, total: 0 } });
    expect(deletionText(empty)).toContain('no questions and no candidates');
  });
});

it('explains a violation limit of 0 as record only', () => {
  expect(violationLimitText(0)).toContain('recorded only');
  expect(violationLimitText(1)).toContain('after 1 violation.');
});
