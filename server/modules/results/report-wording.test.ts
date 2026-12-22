import { describe, expect, it } from 'vitest';
import { PROCTOR_EVENT_TYPES } from '../../../shared/proctor';
import { answer, coding, event, mcq, subjective } from './report-fixtures';
import { answerKeyText, answerText, eventDetails, questionPreview, testCaseText } from './report-wording';
import { countLines, excelDuration } from './report-workbook';

describe('eventDetails', () => {
  const details = (...args: Parameters<typeof event>) => eventDetails(event(...args), true);

  it('puts the recorded facts into words', () => {
    expect(details(1, 'submitted', 0, { meta: { reason: 'violation_limit' } })).toBe(
      'Auto-submitted: violation limit reached.',
    );
    expect(details(1, 'time_extended', 0, { meta: { minutes: 10, by: 'Asha' } })).toBe(
      '10 minutes added by Asha.',
    );
    expect(details(1, 'reopened', 0, { meta: { minutes: 1, by: 'Asha' } })).toBe(
      'Reopened by Asha with 1 minute to continue.',
    );
    expect(details(1, 'ip_changed', 0, { meta: { from: '10.0.0.1', to: '10.0.0.2' } })).toContain(
      'From 10.0.0.1 to 10.0.0.2.',
    );
    expect(details(1, 'shortcut_blocked', 0, { meta: { combo: 'Ctrl+P' } })).toContain('Keys: Ctrl+P.');
    expect(details(1, 'connection_lost', 0, { durationMs: 1, meta: { untilSubmission: true } })).toContain(
      'still down when the test ended',
    );
  });

  it('says when an episode never ended, depending on whether the test is over', () => {
    const open = event(1, 'focus_lost', 0);
    expect(eventDetails(open, true)).toContain('did not return before the test ended');
    expect(eventDetails(open, false)).toContain('had not returned when this report was generated');
    expect(eventDetails({ ...open, durationMs: 5_000 }, true)).not.toContain('return');
    expect(details(1, 'multiple_monitors', 0)).toContain('monitor was not removed');
  });

  it('ignores details of an unexpected shape and never shows internal names', () => {
    for (const type of PROCTOR_EVENT_TYPES) {
      const meta = { reason: 'toString', length: 'x', minutes: null, by: 3, combo: {}, someKey: 'raw_value' };
      const text = eventDetails(event(1, type, 0, { meta }), true);
      expect(text.length, type).toBeGreaterThan(10);
      expect(text, type).not.toMatch(/undefined|null|object|function|NaN|[a-z]+_[a-z]+|someKey/);
    }
  });
});

describe('answers and questions', () => {
  it('lists chosen options in paper order and mentions removed ones', () => {
    const selected = { type: 'mcq' as const, selectedOptionIds: ['o3', 'gone', 'o1'] };
    expect(answerText(mcq(1), selected)).toBe(
      'A. Red\nC. Blue\n(an option that is no longer in the question)',
    );
  });

  it('counts test cases in the key of a coding question without a reference solution', () => {
    const question = coding(1, {
      config: { starterCode: '', referenceSolution: ' ', timeLimitMs: 1_000 },
      testCases: [{ id: 1, input: '', expectedOutput: '', isSample: false, weight: 1 }],
    });
    expect(answerKeyText(question)).toBe('Scored by 1 test case (0 sample, 1 hidden).');
  });

  it('explains missing test results', () => {
    const response = { type: 'coding' as const, code: 'x' };
    const failed = {
      kind: 'coding' as const,
      cases: [],
      passedCount: 0,
      totalCount: 2,
      passedWeight: 0,
      totalWeight: 2,
      gradedAt: 0,
      error: 'worker exited',
    };
    expect(testCaseText(answer(coding(1), response, { gradingPending: true }), true)).toBe(
      'Waiting to be graded',
    );
    expect(testCaseText(answer(coding(1), response, { grading: failed }), true)).toMatch(/by hand/);
    expect(testCaseText(answer(coding(1), response), false)).toBe('');
  });

  it('shortens a question to one line without code fences or halved characters', () => {
    expect(questionPreview(subjective(1, { body: 'What is\n\n```python\nx = 1\n```\n?' }))).toBe(
      'What is x = 1 ?',
    );
    const preview = questionPreview(subjective(1, { body: '😀'.repeat(300) }));
    expect(preview).toBe(`${'😀'.repeat(199)}…`);
  });
});

describe('cell helpers', () => {
  it('counts wrapped lines up to a maximum', () => {
    expect(countLines('', 10, 8)).toBe(1);
    expect(countLines('a\n\nb', 10, 8)).toBe(3);
    expect(countLines('x'.repeat(25), 10, 8)).toBe(3);
    expect(countLines('x\n'.repeat(100_000), 10, 8)).toBe(8);
  });

  it('stores durations as fractions of a day in whole seconds', () => {
    expect(excelDuration(null)).toBeNull();
    expect(excelDuration(43_200_400)).toBe(0.5);
    expect(excelDuration(-5)).toBe(0);
  });
});
