/** Request bodies and small helpers shared by this folder's tests. */
import type { Harness } from '../../testing';
import type {
  CodingQuestionInput,
  McqQuestionInput,
  Question,
  SubjectiveQuestionInput,
} from '../../../shared/types';

export const mcqInput = (overrides: Partial<McqQuestionInput> = {}): McqQuestionInput => ({
  type: 'mcq',
  body: 'Pick the even number',
  marks: 2,
  options: [{ text: '1' }, { text: '2' }, { text: '3' }],
  correctOptionIndexes: [1],
  ...overrides,
});

export const subjectiveInput = (
  overrides: Partial<SubjectiveQuestionInput> = {},
): SubjectiveQuestionInput => ({
  type: 'subjective',
  body: 'Describe a deadlock',
  marks: 5,
  ...overrides,
});

export const codingInput = (overrides: Partial<CodingQuestionInput> = {}): CodingQuestionInput => ({
  type: 'coding',
  title: 'Echo',
  body: 'Print the input',
  marks: 10,
  testCases: [
    { input: 'a\n', expectedOutput: 'a\n', isSample: true },
    { input: 'b\n', expectedOutput: 'b\n', isSample: false, weight: 3 },
  ],
  ...overrides,
});

export function count(
  h: Harness,
  table: 'tests' | 'questions' | 'test_cases' | 'candidates' | 'attempts',
): number {
  return h.ctx.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;
}

export async function questionsOf(h: Harness, testId: number): Promise<Question[]> {
  const res = await h.agent.get(`/api/admin/tests/${testId}/questions`).expect(200);
  return res.body.questions as Question[];
}

/** The audit entries written so far, oldest first (without the sign-in of the harness). */
export function auditLog(
  h: Harness,
): { action: string; admin_id: number; entity_type: string; entity_id: number; detail: unknown }[] {
  const rows = h.ctx.db
    .prepare(
      `SELECT action, admin_id, entity_type, entity_id, detail FROM audit_log
        WHERE action <> 'admin.login' ORDER BY id`,
    )
    .all() as { action: string; admin_id: number; entity_type: string; entity_id: number; detail: string }[];
  return rows.map((row) => ({ ...row, detail: JSON.parse(row.detail) as unknown }));
}
