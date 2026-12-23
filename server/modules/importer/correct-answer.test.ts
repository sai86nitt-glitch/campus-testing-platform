import { describe, expect, it } from 'vitest';
import { parseCorrectAnswer } from './correct-answer';

const OPTIONS = { A: 'list', B: 'tuple', C: 'dict', D: 'str', E: '', F: '' };

describe('parseCorrectAnswer', () => {
  it.each([
    ['B', 'B'],
    ['b', 'B'],
    [' A , C ', 'AC'],
    ['A;C', 'AC'],
    ['a/c', 'AC'],
    ['A|C', 'AC'],
    ['A & C', 'AC'],
    ['A+C', 'AC'],
    ['A and C', 'AC'],
    ['A C', 'AC'],
    ['C, A, C, a', 'AC'],
    ['(b)', 'B'],
    ['B.', 'B'],
    ['b)', 'B'],
    ['Option B', 'B'],
    ['Options A and D', 'AD'],
    ['Ans: C', 'C'],
    ['\u00a0Ｂ\u200b', 'B'],
    ['A,\nC', 'AC'],
  ])('reads %j as %s', (input, letters) => {
    expect(parseCorrectAnswer(input, OPTIONS)).toEqual({
      ok: true,
      letters: letters.split(''),
      warnings: [],
    });
  });

  it.each([
    ['AC', 'AC'],
    ['ABD', 'ABD'],
    ['Tuple', 'B'],
    ['  DICT ', 'C'],
  ])('reads %j as %s with a warning', (input, letters) => {
    const answer = parseCorrectAnswer(input, OPTIONS);
    expect(answer).toMatchObject({ ok: true, letters: letters.split('') });
    expect(answer.ok && answer.warnings).toHaveLength(1);
  });

  it.each([
    ['', /required/],
    ['2', /is a number/],
    ['1,3', /is a number/],
    ['E', /Option E, but that option is empty/],
    ['A,F', /Option F/],
    ['G', /not valid/],
    ['A,X', /"X" is not an option letter/],
    ['AA', /not valid/],
    ['yes', /not valid/],
    ['B or C', /not valid/],
    ['none', /not valid/],
  ])('refuses %j', (input, message) => {
    const answer = parseCorrectAnswer(input, OPTIONS);
    expect(!answer.ok && answer.message).toMatch(message);
  });

  it('prefers the option whose text is "AC" over the letters A and C', () => {
    expect(parseCorrectAnswer('AC', { A: 'DC', B: 'AC', C: 'Both' })).toMatchObject({
      ok: true,
      letters: ['B'],
    });
  });

  it('warns when the letter is also the text of another option', () => {
    const answer = parseCorrectAnswer('B', { A: 'B', B: 'A' });
    expect(answer).toMatchObject({ ok: true, letters: ['B'] });
    expect(answer.ok && answer.warnings).toHaveLength(1);
  });

  it('refuses text that fits two options, and numbers even when an option has that text', () => {
    expect(parseCorrectAnswer('same', { A: 'same', B: 'Same' }).ok).toBe(false);
    expect(parseCorrectAnswer('3', { A: '4', B: '3' }).ok).toBe(false);
  });
});
