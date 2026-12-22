/** Persistence of questions: the one place that turns a validated QuestionInput into rows. */
import type { z } from 'zod';
import type { Db } from './index';
import { shortId } from '../lib/crypto';
import { PYTHON } from '../../shared/constants';
import type { questionInputSchema } from '../../shared/schemas';
import type { CodingConfig, McqConfig, SubjectiveConfig } from '../../shared/types';

/** A question input after `questionInputSchema` validation. */
export type ParsedQuestionInput = z.output<typeof questionInputSchema>;

/**
 * Builds the JSON stored in questions.config. For MCQ, options that carry an id keep it (so existing
 * answers stay valid when a question is edited) and new options get a fresh id.
 */
export function buildQuestionConfig(input: ParsedQuestionInput): McqConfig | SubjectiveConfig | CodingConfig {
  switch (input.type) {
    case 'mcq': {
      const used = new Set<string>();
      const options = input.options.map((option) => {
        let id = option.id && !used.has(option.id) ? option.id : shortId(4);
        while (used.has(id)) id = shortId(4);
        used.add(id);
        return { id, text: option.text };
      });
      const correctOptionIds = [...new Set(input.correctOptionIndexes)]
        .sort((a, b) => a - b)
        .map((i) => options[i]!.id);
      return { options, correctOptionIds, multiSelect: input.multiSelect ?? correctOptionIds.length > 1 };
    }
    case 'subjective':
      return { maxWords: input.maxWords ?? null, modelAnswer: input.modelAnswer ?? '' };
    case 'coding':
      return {
        starterCode: input.starterCode ?? '',
        referenceSolution: input.referenceSolution ?? '',
        timeLimitMs: input.timeLimitMs ?? PYTHON.defaultTimeLimitMs,
      };
  }
}

/** Replaces all test cases of a coding question (ids change). */
export function replaceTestCases(
  db: Db,
  questionId: number,
  cases: readonly { input: string; expectedOutput: string; isSample: boolean; weight?: number }[],
): void {
  db.prepare('DELETE FROM test_cases WHERE question_id = ?').run(questionId);
  const insert = db.prepare(
    'INSERT INTO test_cases (question_id, position, input, expected_output, is_sample, weight) VALUES (?, ?, ?, ?, ?, ?)',
  );
  cases.forEach((c, index) =>
    insert.run(questionId, index, c.input, c.expectedOutput, c.isSample ? 1 : 0, c.weight ?? 1),
  );
}

/** Inserts a question (and its test cases) at `position`; returns the new id. Call inside a transaction. */
export function insertQuestion(
  db: Db,
  testId: number,
  position: number,
  input: ParsedQuestionInput,
  now: number,
): number {
  const info = db
    .prepare(
      `INSERT INTO questions (test_id, position, type, section, title, body, marks, negative_marks, difficulty,
                              config, explanation, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      testId,
      position,
      input.type,
      input.section ?? '',
      input.title ?? '',
      input.body,
      input.marks,
      input.type === 'mcq' ? (input.negativeMarks ?? 0) : 0,
      input.difficulty ?? null,
      JSON.stringify(buildQuestionConfig(input)),
      input.explanation ?? '',
      now,
      now,
    );
  const id = Number(info.lastInsertRowid);
  if (input.type === 'coding') replaceTestCases(db, id, input.testCases);
  return id;
}

/** Next free position (= number of questions) in a test. */
export function nextQuestionPosition(db: Db, testId: number): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM questions WHERE test_id = ?')
    .get(testId) as {
    next: number;
  };
  return row.next;
}
