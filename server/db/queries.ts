/**
 * Row → DTO mappers and the read queries that several modules share. Module-specific SQL lives in the
 * module; put a query here only when more than one module needs it.
 */
import { parseJson, type Db } from './index';
import type {
  AdminRow,
  AnswerRow,
  AttemptRow,
  CandidateRow,
  ProctorEventRow,
  QuestionRow,
  TestCaseRow,
  TestRow,
} from './rows';
import { withDefaultSettings } from '../../shared/defaults';
import { PYTHON } from '../../shared/constants';
import type {
  AdminUser,
  AnswerResponse,
  Candidate,
  CodingConfig,
  CodingGradingDetail,
  McqConfig,
  ProctorEvent,
  Question,
  QuestionCounts,
  SubjectiveConfig,
  TestCase,
  TestSettings,
} from '../../shared/types';

// ───────────────────────────── admins ─────────────────────────────

export function toAdminUser(row: AdminRow): AdminUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

// ───────────────────────────── tests ─────────────────────────────

export function getTestRow(db: Db, id: number): TestRow | undefined {
  return db.prepare('SELECT * FROM tests WHERE id = ?').get(id) as TestRow | undefined;
}

export function getTestRowByShareToken(db: Db, shareToken: string): TestRow | undefined {
  return db.prepare('SELECT * FROM tests WHERE share_token = ?').get(shareToken) as TestRow | undefined;
}

export function testSettings(row: TestRow): TestSettings {
  return withDefaultSettings(parseJson<unknown>(row.settings, null));
}

export function testHasAttempts(db: Db, testId: number): boolean {
  return db.prepare('SELECT 1 FROM attempts WHERE test_id = ? LIMIT 1').get(testId) !== undefined;
}

export function questionCounts(db: Db, testId: number): QuestionCounts & { totalMarks: number } {
  const rows = db
    .prepare(
      'SELECT type, COUNT(*) AS n, COALESCE(SUM(marks), 0) AS marks FROM questions WHERE test_id = ? GROUP BY type',
    )
    .all(testId) as { type: 'mcq' | 'subjective' | 'coding'; n: number; marks: number }[];
  const counts = { mcq: 0, subjective: 0, coding: 0, total: 0, totalMarks: 0 };
  for (const r of rows) {
    counts[r.type] = r.n;
    counts.total += r.n;
    counts.totalMarks += r.marks;
  }
  counts.totalMarks = Math.round(counts.totalMarks * 100) / 100;
  return counts;
}

// ───────────────────────────── questions ─────────────────────────────

export function toTestCase(row: TestCaseRow): TestCase {
  return {
    id: row.id,
    input: row.input,
    expectedOutput: row.expected_output,
    isSample: row.is_sample === 1,
    weight: row.weight,
  };
}

export function toQuestion(row: QuestionRow, testCases: TestCaseRow[] = []): Question {
  const base = {
    id: row.id,
    testId: row.test_id,
    position: row.position,
    section: row.section,
    title: row.title,
    body: row.body,
    marks: row.marks,
    negativeMarks: row.negative_marks,
    difficulty: row.difficulty,
    explanation: row.explanation,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  switch (row.type) {
    case 'mcq': {
      const config = parseJson<McqConfig>(row.config, {
        options: [],
        correctOptionIds: [],
        multiSelect: false,
      });
      return { ...base, type: 'mcq', config };
    }
    case 'subjective': {
      const config = parseJson<Partial<SubjectiveConfig>>(row.config, {});
      return {
        ...base,
        type: 'subjective',
        config: { maxWords: config.maxWords ?? null, modelAnswer: config.modelAnswer ?? '' },
      };
    }
    case 'coding': {
      const config = parseJson<Partial<CodingConfig>>(row.config, {});
      return {
        ...base,
        type: 'coding',
        config: {
          starterCode: config.starterCode ?? '',
          referenceSolution: config.referenceSolution ?? '',
          timeLimitMs: config.timeLimitMs ?? PYTHON.defaultTimeLimitMs,
        },
        testCases: testCases.map(toTestCase),
      };
    }
  }
}

/** All questions of a test in canonical order, coding questions with their test cases. */
export function listQuestions(db: Db, testId: number): Question[] {
  const rows = db
    .prepare('SELECT * FROM questions WHERE test_id = ? ORDER BY position, id')
    .all(testId) as QuestionRow[];
  const cases = db
    .prepare(
      `SELECT tc.* FROM test_cases tc JOIN questions q ON q.id = tc.question_id
       WHERE q.test_id = ? ORDER BY tc.question_id, tc.position, tc.id`,
    )
    .all(testId) as TestCaseRow[];
  const byQuestion = new Map<number, TestCaseRow[]>();
  for (const c of cases) {
    const list = byQuestion.get(c.question_id);
    if (list) list.push(c);
    else byQuestion.set(c.question_id, [c]);
  }
  return rows.map((r) => toQuestion(r, byQuestion.get(r.id) ?? []));
}

export function getQuestion(db: Db, id: number): Question | undefined {
  const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as QuestionRow | undefined;
  if (!row) return undefined;
  const cases = db
    .prepare('SELECT * FROM test_cases WHERE question_id = ? ORDER BY position, id')
    .all(id) as TestCaseRow[];
  return toQuestion(row, cases);
}

// ───────────────────────────── candidates ─────────────────────────────

export function toCandidate(row: CandidateRow, origin: string): Candidate {
  return {
    id: row.id,
    testId: row.test_id,
    name: row.name,
    email: row.email,
    rollNumber: row.roll_number,
    college: row.college,
    branch: row.branch,
    phone: row.phone,
    source: row.source,
    inviteUrl: `${origin}/c/${row.invite_token}`,
    createdAt: row.created_at,
  };
}

export function getCandidateRow(db: Db, id: number): CandidateRow | undefined {
  return db.prepare('SELECT * FROM candidates WHERE id = ?').get(id) as CandidateRow | undefined;
}

export function getCandidateRowByInviteToken(db: Db, inviteToken: string): CandidateRow | undefined {
  return db.prepare('SELECT * FROM candidates WHERE invite_token = ?').get(inviteToken) as
    CandidateRow | undefined;
}

// ───────────────────────────── attempts, answers, events ─────────────────────────────

export function getAttemptRow(db: Db, id: number): AttemptRow | undefined {
  return db.prepare('SELECT * FROM attempts WHERE id = ?').get(id) as AttemptRow | undefined;
}

export function getAttemptRowByCandidate(db: Db, candidateId: number): AttemptRow | undefined {
  return db.prepare('SELECT * FROM attempts WHERE candidate_id = ?').get(candidateId) as
    AttemptRow | undefined;
}

export function listAnswerRows(db: Db, attemptId: number): AnswerRow[] {
  return db.prepare('SELECT * FROM answers WHERE attempt_id = ?').all(attemptId) as AnswerRow[];
}

export function answerResponse(row: Pick<AnswerRow, 'response'>): AnswerResponse | null {
  return parseJson<AnswerResponse | null>(row.response, null);
}

export function answerGradingDetail(row: Pick<AnswerRow, 'grading_detail'>): CodingGradingDetail | null {
  return parseJson<CodingGradingDetail | null>(row.grading_detail, null);
}

export function toProctorEvent(row: ProctorEventRow): ProctorEvent {
  return {
    id: row.id,
    type: row.type,
    severity: row.severity,
    occurredAt: row.occurred_at,
    durationMs: row.duration_ms,
    questionId: row.question_id,
    meta: parseJson<Record<string, unknown> | null>(row.meta, null),
  };
}

export function listProctorEventRows(db: Db, attemptId: number): ProctorEventRow[] {
  return db
    .prepare('SELECT * FROM proctor_events WHERE attempt_id = ? ORDER BY occurred_at, id')
    .all(attemptId) as ProctorEventRow[];
}

// ───────────────────────────── audit ─────────────────────────────

export function audit(
  db: Db,
  now: number,
  adminId: number | null,
  action: string,
  entityType: string,
  entityId: number | null,
  detail?: Record<string, unknown>,
): void {
  db.prepare(
    'INSERT INTO audit_log (admin_id, action, entity_type, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(adminId, action, entityType, entityId, detail ? JSON.stringify(detail) : null, now);
}
