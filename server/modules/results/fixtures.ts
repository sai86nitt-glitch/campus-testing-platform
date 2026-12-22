/** Small helpers shared by this folder's HTTP tests (the Excel tests have their own report-fixtures). */
import type { AttemptRow, CandidateRow, TestRow } from '../../db/rows';
import {
  FakePython,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedSampleQuestions,
  seedTest,
  type Harness,
  type SeedTestOptions,
} from '../../testing';
import type { AttemptReport, AttemptSummary, Question } from '../../../shared/types';

export const MINUTE = 60_000;

/** Behaves like a correct solution of the sample coding question: prints the sum of the numbers read. */
export const summingPython = () =>
  new FakePython(({ stdin }) => ({
    stdout: `${(stdin ?? '')
      .trim()
      .split(/\s+/)
      .reduce((sum, n) => sum + Number(n), 0)}\n`,
  }));

export interface Drive {
  test: TestRow;
  /** Single-choice MCQ (2 marks, −0.5), multi-select MCQ (3), subjective (5), coding (10). */
  questions: [Question, Question, Question, Question];
}

export function seedDrive(h: Harness, options: SeedTestOptions = {}): Drive {
  const test = seedTest(h.ctx, options);
  return { test, questions: seedSampleQuestions(h.ctx, test.id) as Drive['questions'] };
}

export function start(
  h: Harness,
  { test }: Drive,
  name = 'Asha Rao',
): { candidate: CandidateRow; attempt: AttemptRow } {
  const candidate = seedCandidate(h.ctx, test.id, { name });
  return { candidate, attempt: seedAttempt(h.ctx, candidate).attempt };
}

/** Answers MCQ 1 by option index (the correct one is 1). */
export function answerMcq(
  h: Harness,
  { questions: [mcq] }: Drive,
  attemptId: number,
  option: number,
): number {
  if (mcq.type !== 'mcq') throw new Error('expected an MCQ');
  return seedAnswer(h.ctx, attemptId, mcq.id, {
    type: 'mcq',
    selectedOptionIds: [mcq.config.options[option]!.id],
  });
}

export const answerText = (
  h: Harness,
  { questions }: Drive,
  attemptId: number,
  text = 'Threads share memory.',
) => seedAnswer(h.ctx, attemptId, questions[2].id, { type: 'subjective', text });

export const answerCode = (h: Harness, { questions }: Drive, attemptId: number, code = 'print(sum())') =>
  seedAnswer(h.ctx, attemptId, questions[3].id, { type: 'coding', code });

export async function getReport(h: Harness, attemptId: number): Promise<AttemptReport> {
  return (await h.agent.get(`/api/admin/attempts/${attemptId}`).expect(200)).body as AttemptReport;
}

export async function getSummary(h: Harness, attemptId: number): Promise<AttemptSummary> {
  return (await getReport(h, attemptId)).attempt;
}

export function auditLog(h: Harness) {
  const rows = h.ctx.db
    .prepare(
      `SELECT action, admin_id, entity_type, entity_id, detail FROM audit_log
        WHERE action <> 'admin.login' ORDER BY id`,
    )
    .all() as { action: string; admin_id: number; entity_type: string; entity_id: number; detail: string }[];
  return rows.map((row) => ({ ...row, detail: JSON.parse(row.detail) as unknown }));
}
