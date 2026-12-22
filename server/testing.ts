/**
 * Test helpers. Every server test file builds its own isolated harness:
 *
 *   const h = await createHarness();
 *   const res = await h.agent.get('/api/admin/tests');   // signed-in admin
 *   h.clock.advance(60_000);
 *   await h.close();
 */
import type { Express } from 'express';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from './app';
import { loadConfig, type Config } from './config';
import type { AppContext } from './context';
import { openDatabase } from './db';
import {
  getAttemptRow,
  getCandidateRow,
  getQuestion,
  getTestRow,
  listQuestions,
  toAdminUser,
} from './db/queries';
import { insertQuestion, nextQuestionPosition } from './db/questions';
import type { AdminRow, AttemptRow, CandidateRow, TestRow } from './db/rows';
import { hashPassword, randomToken, sha256 } from './lib/crypto';
import { silentLogger } from './lib/logger';
import { startGrader, type GraderHandle } from './modules/grading';
import { PythonPool, type PythonRunner, type PythonRunRequest } from './sandbox/pool';
import type { AccessMode, TestStatus } from '../shared/constants';
import { withDefaultSettings } from '../shared/defaults';
import { eventDef, type ProctorEventType } from '../shared/proctor';
import { questionInputSchema } from '../shared/schemas';
import type {
  AdminUser,
  AnswerResponse,
  CandidateFieldSettings,
  CandidateInput,
  ProctoringSettings,
  Question,
  QuestionInput,
  RunResult,
  TestSettings,
} from '../shared/types';

export const TEST_ADMIN = {
  email: 'admin@test.local',
  password: 'correct-horse-battery',
  name: 'Test Admin',
};
/** 2026-01-15T10:00:00Z */
export const TEST_EPOCH = 1768471200000;

export interface TestClock {
  now(): number;
  set(time: number): void;
  advance(ms: number): void;
}

export function createClock(start = TEST_EPOCH): TestClock {
  let t = start;
  return {
    now: () => t,
    set: (time) => {
      t = time;
    },
    advance: (ms) => {
      t += ms;
    },
  };
}

/**
 * Scriptable stand-in for the Python sandbox. By default every run succeeds and echoes stdin to stdout;
 * pass a handler to decide the result from the request.
 */
export class FakePython implements PythonRunner {
  readonly calls: PythonRunRequest[] = [];
  constructor(
    private handler?: (request: PythonRunRequest) => Partial<RunResult> | Promise<Partial<RunResult>>,
  ) {}
  setHandler(handler: (request: PythonRunRequest) => Partial<RunResult> | Promise<Partial<RunResult>>): void {
    this.handler = handler;
  }
  async run(request: PythonRunRequest): Promise<RunResult> {
    this.calls.push(request);
    const partial = this.handler ? await this.handler(request) : { stdout: request.stdin ?? '' };
    return {
      status: 'ok',
      exitCode: 0,
      stdout: '',
      stderr: '',
      timeMs: 1,
      outputTruncated: false,
      ...partial,
    };
  }
}

let sharedPool: PythonPool | null = null;
/** One real sandbox pool per test process (tests that need actual Python). Never closed explicitly. */
export function realPython(): PythonPool {
  sharedPool ??= new PythonPool({
    wasmPath: fileURLToPath(new URL('../runtime/python/python.wasm', import.meta.url)),
    size: 2,
  });
  return sharedPool;
}

export interface TestContextOptions {
  python?: PythonRunner;
  config?: Partial<Config>;
  startAt?: number;
}

export function createTestContext(options: TestContextOptions = {}): { ctx: AppContext; clock: TestClock } {
  const clock = createClock(options.startAt);
  const config: Config = {
    ...loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    baseUrl: 'http://test.local',
    ...options.config,
  };
  const ctx: AppContext = {
    config,
    db: openDatabase(':memory:'),
    now: clock.now,
    python: options.python ?? new FakePython(),
    logger: silentLogger,
    kickGrader: () => {},
  };
  return { ctx, clock };
}

let adminHash: Promise<string> | null = null;

/** Inserts the standard test admin (owner) without going through the API. */
export async function insertTestAdmin(
  ctx: AppContext,
  overrides: Partial<{ email: string; role: 'owner' | 'admin'; name: string }> = {},
): Promise<AdminUser> {
  adminHash ??= hashPassword(TEST_ADMIN.password);
  const info = ctx.db
    .prepare(
      'INSERT INTO admins (email, name, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)',
    )
    .run(
      overrides.email ?? TEST_ADMIN.email,
      overrides.name ?? TEST_ADMIN.name,
      await adminHash,
      overrides.role ?? 'owner',
      ctx.now(),
    );
  return toAdminUser(
    ctx.db.prepare('SELECT * FROM admins WHERE id = ?').get(info.lastInsertRowid) as AdminRow,
  );
}

export interface Harness {
  ctx: AppContext;
  app: Express;
  clock: TestClock;
  admin: AdminUser;
  /** supertest agent already signed in as the test admin (keeps the session cookie). */
  agent: ReturnType<typeof request.agent>;
  /** Unauthenticated supertest client. */
  anon: ReturnType<typeof request>;
  /** Starts the real grading loop on this harness (idempotent; stopped by close()). */
  startGrader(): GraderHandle;
  close(): Promise<void>;
}

export async function createHarness(options: TestContextOptions = {}): Promise<Harness> {
  const { ctx, clock } = createTestContext(options);
  const app = createApp(ctx);
  const admin = await insertTestAdmin(ctx);
  const agent = request.agent(app);
  const res = await agent
    .post('/api/admin/auth/login')
    .send({ email: TEST_ADMIN.email, password: TEST_ADMIN.password });
  if (res.status !== 200) throw new Error(`test login failed: ${res.status} ${JSON.stringify(res.body)}`);
  let grader: GraderHandle | null = null;
  return {
    ctx,
    app,
    clock,
    admin,
    agent,
    anon: request(app),
    startGrader: () => (grader ??= startGrader(ctx)),
    close: async () => {
      await grader?.stop();
      ctx.db.close();
    },
  };
}

// ───────────────────────────── seeding (direct inserts, independent of the HTTP modules) ─────────────────────────────

export interface SeedTestOptions {
  title?: string;
  description?: string;
  instructions?: string;
  /** Default 'published'. */
  status?: TestStatus;
  /** Default 60. */
  durationMinutes?: number;
  /** Default 'open'. */
  accessMode?: AccessMode;
  accessCode?: string | null;
  startsAt?: number | null;
  endsAt?: number | null;
  passPercent?: number | null;
  /** Merged over DEFAULT_TEST_SETTINGS. */
  settings?: Partial<Omit<TestSettings, 'proctoring' | 'candidateFields'>> & {
    proctoring?: Partial<ProctoringSettings>;
    candidateFields?: Partial<CandidateFieldSettings>;
  };
}

/** Inserts a test row (published by default) and returns it. */
export function seedTest(ctx: AppContext, options: SeedTestOptions = {}): TestRow {
  const now = ctx.now();
  const info = ctx.db
    .prepare(
      `INSERT INTO tests (title, description, instructions, duration_minutes, status, access_mode, share_token,
                          access_code, starts_at, ends_at, pass_percent, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      options.title ?? 'Sample test',
      options.description ?? '',
      options.instructions ?? '',
      options.durationMinutes ?? 60,
      options.status ?? 'published',
      options.accessMode ?? 'open',
      randomToken(12),
      options.accessCode ?? null,
      options.startsAt ?? null,
      options.endsAt ?? null,
      options.passPercent ?? null,
      JSON.stringify(withDefaultSettings(options.settings)),
      now,
      now,
    );
  return getTestRow(ctx.db, Number(info.lastInsertRowid))!;
}

/** Validates the input with the real schema and appends the question to the test. */
export function seedQuestion(ctx: AppContext, testId: number, input: QuestionInput): Question {
  const parsed = questionInputSchema.parse(input);
  const id = insertQuestion(ctx.db, testId, nextQuestionPosition(ctx.db, testId), parsed, ctx.now());
  return getQuestion(ctx.db, id)!;
}

/** A small mixed question set: 2 MCQ (single + multi-select, with negative marks), 1 subjective, 1 coding. */
export function seedSampleQuestions(ctx: AppContext, testId: number): Question[] {
  return [
    seedQuestion(ctx, testId, {
      type: 'mcq',
      section: 'Aptitude',
      body: 'What is 2 + 2?',
      marks: 2,
      negativeMarks: 0.5,
      options: [{ text: '3' }, { text: '4' }, { text: '5' }, { text: '22' }],
      correctOptionIndexes: [1],
    }),
    seedQuestion(ctx, testId, {
      type: 'mcq',
      section: 'Aptitude',
      body: 'Which of these are prime numbers?',
      marks: 3,
      options: [{ text: '2' }, { text: '4' }, { text: '7' }, { text: '9' }],
      correctOptionIndexes: [0, 2],
    }),
    seedQuestion(ctx, testId, {
      type: 'subjective',
      section: 'Written',
      body: 'Explain the difference between a process and a thread.',
      marks: 5,
      maxWords: 150,
      modelAnswer: 'A process has its own address space; threads share the address space of their process.',
    }),
    seedQuestion(ctx, testId, {
      type: 'coding',
      section: 'Coding',
      title: 'Sum of two numbers',
      body: 'Read two integers from standard input and print their sum.',
      marks: 10,
      starterCode: 'a, b = map(int, input().split())\n',
      referenceSolution: 'a, b = map(int, input().split())\nprint(a + b)\n',
      timeLimitMs: 5000,
      testCases: [
        { input: '1 2\n', expectedOutput: '3\n', isSample: true },
        { input: '10 -4\n', expectedOutput: '6\n', isSample: false },
        { input: '1000000 2000000\n', expectedOutput: '3000000\n', isSample: false, weight: 2 },
      ],
    }),
  ];
}

let candidateCounter = 0;

/** Inserts a candidate (source 'invited' by default) and returns the row, including its invite token. */
export function seedCandidate(
  ctx: AppContext,
  testId: number,
  overrides: Partial<CandidateInput> & { source?: 'invited' | 'self' } = {},
): CandidateRow {
  candidateCounter += 1;
  const info = ctx.db
    .prepare(
      `INSERT INTO candidates (test_id, name, email, roll_number, college, branch, phone, invite_token, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      testId,
      overrides.name ?? `Candidate ${candidateCounter}`,
      (overrides.email ?? `candidate${candidateCounter}@example.com`).toLowerCase(),
      overrides.rollNumber ?? '',
      overrides.college ?? '',
      overrides.branch ?? '',
      overrides.phone ?? '',
      randomToken(16),
      overrides.source ?? 'invited',
      ctx.now(),
    );
  return getCandidateRow(ctx.db, Number(info.lastInsertRowid))!;
}

/** A realistic ClientInfo for start requests (desktop Chrome, single monitor). */
export const TEST_CLIENT_INFO = {
  userAgent:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  platform: 'Win32',
  language: 'en-IN',
  timeZone: 'Asia/Kolkata',
  screenWidth: 1920,
  screenHeight: 1080,
  viewportWidth: 1920,
  viewportHeight: 1080,
  devicePixelRatio: 1,
  isExtended: false,
  touchPoints: 0,
} as const;

export interface SeedAttemptOptions {
  /** Default ctx.now(). */
  startedAt?: number;
  /** Default: the test's duration. */
  durationMs?: number;
  ip?: string | null;
  userAgent?: string;
}

/**
 * Inserts an in-progress attempt exactly as a fresh start would leave it (canonical question and option
 * order, no answers) and returns it with its Bearer token. Use it when a test needs an attempt but is not
 * about the start endpoint itself.
 */
export function seedAttempt(
  ctx: AppContext,
  candidate: CandidateRow,
  options: SeedAttemptOptions = {},
): { attempt: AttemptRow; token: string } {
  const test = getTestRow(ctx.db, candidate.test_id)!;
  const questions = listQuestions(ctx.db, test.id);
  const startedAt = options.startedAt ?? ctx.now();
  const token = randomToken();
  const optionOrder: Record<number, string[]> = {};
  for (const q of questions) if (q.type === 'mcq') optionOrder[q.id] = q.config.options.map((o) => o.id);
  const info = ctx.db
    .prepare(
      `INSERT INTO attempts (test_id, candidate_id, token_hash, started_at, deadline_at, question_order, option_order,
                             ip, user_agent, client_info, last_heartbeat_at, question_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      test.id,
      candidate.id,
      sha256(token),
      startedAt,
      startedAt + (options.durationMs ?? test.duration_minutes * 60_000),
      JSON.stringify(questions.map((q) => q.id)),
      JSON.stringify(optionOrder),
      options.ip ?? '203.0.113.7',
      options.userAgent ?? TEST_CLIENT_INFO.userAgent,
      JSON.stringify(TEST_CLIENT_INFO),
      startedAt,
      questions.length,
      startedAt,
    );
  return { attempt: getAttemptRow(ctx.db, Number(info.lastInsertRowid))!, token };
}

/** Stores (or replaces) the candidate's response to one question, as a sync would. Returns the answer id. */
export function seedAnswer(
  ctx: AppContext,
  attemptId: number,
  questionId: number,
  response: AnswerResponse | null,
  extra: { flagged?: boolean; visited?: boolean; timeSpentMs?: number } = {},
): number {
  ctx.db
    .prepare(
      `INSERT INTO answers (attempt_id, question_id, response, flagged, visited, client_seq, time_spent_ms, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (attempt_id, question_id) DO UPDATE SET
         response = excluded.response, flagged = excluded.flagged, visited = excluded.visited,
         client_seq = answers.client_seq + 1, time_spent_ms = excluded.time_spent_ms, updated_at = excluded.updated_at`,
    )
    .run(
      attemptId,
      questionId,
      response ? JSON.stringify(response) : null,
      extra.flagged ? 1 : 0,
      extra.visited === false ? 0 : 1,
      extra.timeSpentMs ?? 0,
      ctx.now(),
    );
  const row = ctx.db
    .prepare('SELECT id FROM answers WHERE attempt_id = ? AND question_id = ?')
    .get(attemptId, questionId) as {
    id: number;
  };
  return row.id;
}

/**
 * Stores a proctor event the way the sync endpoint does: severity from the taxonomy, and a violation
 * increments attempts.violation_count. (It does not apply the violation limit.) Returns the event id.
 */
export function seedEvent(
  ctx: AppContext,
  attemptId: number,
  type: ProctorEventType,
  options: {
    occurredAt?: number;
    durationMs?: number | null;
    questionId?: number | null;
    meta?: Record<string, unknown>;
  } = {},
): number {
  const severity = eventDef(type).severity;
  const info = ctx.db
    .prepare(
      `INSERT INTO proctor_events (attempt_id, type, severity, occurred_at, duration_ms, question_id, meta, client_event_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      attemptId,
      type,
      severity,
      options.occurredAt ?? ctx.now(),
      options.durationMs ?? null,
      options.questionId ?? null,
      options.meta ? JSON.stringify(options.meta) : null,
      `seed-${randomToken(6)}`,
      ctx.now(),
    );
  if (severity === 'violation') {
    ctx.db.prepare('UPDATE attempts SET violation_count = violation_count + 1 WHERE id = ?').run(attemptId);
  }
  return Number(info.lastInsertRowid);
}
