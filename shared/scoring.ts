/** Pure scoring rules (SPEC §5, §8). Used by the server grader and by the browser "Run sample tests". */
import type { AnswerResponse, McqConfig } from './types';

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Canonical form used to compare program output with the expected output:
 * CRLF/CR → LF, trailing whitespace removed from every line, trailing blank lines removed.
 */
export function normalizeOutput(s: string): string {
  const lines = s
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+$/g, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

export function outputsMatch(actual: string, expected: string): boolean {
  return normalizeOutput(actual) === normalizeOutput(expected);
}

/** Exact-set match → +marks; any other non-empty selection → −negativeMarks; no selection → 0. */
export function scoreMcq(
  config: Pick<McqConfig, 'correctOptionIds' | 'options'>,
  selectedOptionIds: readonly string[],
  marks: number,
  negativeMarks: number,
): number {
  const valid = new Set(config.options.map((o) => o.id));
  const selected = new Set(selectedOptionIds.filter((id) => valid.has(id)));
  if (selected.size === 0) return 0;
  const correct = new Set(config.correctOptionIds);
  const exact = selected.size === correct.size && [...selected].every((id) => correct.has(id));
  return exact ? marks : negativeMarks > 0 ? -negativeMarks : 0;
}

/** marks × passedWeight ÷ totalWeight, rounded to 2 decimals. */
export function scoreCoding(marks: number, passedWeight: number, totalWeight: number): number {
  if (totalWeight <= 0) return 0;
  return round2((marks * passedWeight) / totalWeight);
}

/** Whether a response counts as "answered" (non-blank). `starterCode` makes untouched starter code unanswered. */
export function isAnswered(response: AnswerResponse | null | undefined, starterCode = ''): boolean {
  if (!response) return false;
  switch (response.type) {
    case 'mcq':
      return response.selectedOptionIds.length > 0;
    case 'subjective':
      return response.text.trim().length > 0;
    case 'coding': {
      const code = response.code.replace(/\r\n?/g, '\n').trim();
      return code.length > 0 && code !== starterCode.replace(/\r\n?/g, '\n').trim();
    }
  }
}

export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

export function percentOf(score: number | null, maxScore: number): number | null {
  if (score == null || maxScore <= 0) return null;
  return round2((Math.max(0, score) / maxScore) * 100);
}
