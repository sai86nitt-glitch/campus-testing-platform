/**
 * Typed access to the HTTP API for arranging and checking test data. The routes, bodies and responses come
 * from shared/api.ts, so a contract change breaks these helpers at compile time.
 *
 * Arrange through the API, act through the UI: a test about the exam screen should not click through the
 * admin console to create its test.
 */
import type { APIRequestContext } from '@playwright/test';
import type { RouteBody, RouteKey, RouteResponse } from '../../shared/api';
import { DEFAULT_TEST_SETTINGS } from '../../shared/defaults';
import type {
  AttemptReport,
  Candidate,
  CandidateInput,
  ProctoringSettings,
  Question,
  QuestionInput,
  ResultsResponse,
  TestDetail,
  TestInput,
} from '../../shared/types';
import { E2E_ADMIN } from './env';

interface CallOptions<K extends RouteKey> {
  params?: Record<string, string | number>;
  body?: RouteBody<K>;
  /** Attempt token of a candidate (Authorization: Bearer). */
  token?: string;
}

export class ApiError extends Error {
  constructor(
    readonly route: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${route} answered ${status}: ${body.slice(0, 400)}`);
  }
}

export class Api {
  constructor(private readonly request: APIRequestContext) {}

  /** Calls a route of shared/api.ts. Throws ApiError unless the answer is 2xx. */
  async call<K extends RouteKey>(key: K, options: CallOptions<K> = {}): Promise<RouteResponse<K>> {
    const [method, template] = key.split(' ') as [string, string];
    const path = template.replace(/:(\w+)/g, (_, name: string) =>
      encodeURIComponent(String(options.params?.[name])),
    );
    const response = await this.request.fetch(path, {
      method,
      ...(options.body !== undefined ? { data: options.body } : {}),
      ...(options.token ? { headers: { authorization: `Bearer ${options.token}` } } : {}),
    });
    if (!response.ok()) throw new ApiError(key, response.status(), await response.text());
    return (await response.json()) as RouteResponse<K>;
  }

  /** Signs this request context in as the admin the e2e server was started with. */
  async signIn(): Promise<void> {
    await this.call('POST /api/admin/auth/login', {
      body: { email: E2E_ADMIN.email, password: E2E_ADMIN.password },
    });
  }

  /**
   * Creates a test with questions. Published unless `publish: false`. Proctoring rules default to the
   * product defaults (fullscreen, tab switches, one display, no copy and paste, 5 violations); pass
   * `proctoring` to change single rules.
   */
  async createTest(options: SeedTestOptions = {}): Promise<SeededTest> {
    const { questions = SAMPLE_QUESTIONS, publish = true, proctoring, ...fields } = options;
    const input: TestInput = {
      title: `E2E test ${nextId()}`,
      durationMinutes: 30,
      ...fields,
      settings: {
        ...DEFAULT_TEST_SETTINGS,
        ...fields.settings,
        proctoring: { ...(fields.settings ?? DEFAULT_TEST_SETTINGS).proctoring, ...proctoring },
      },
    };
    const { test } = await this.call('POST /api/admin/tests', { body: input });
    if (questions.length > 0) {
      await this.call('POST /api/admin/tests/:id/questions/bulk', {
        params: { id: test.id },
        body: { mode: 'append', questions: [...questions] },
      });
    }
    if (publish) {
      await this.call('POST /api/admin/tests/:id/status', {
        params: { id: test.id },
        body: { status: 'published' },
      });
    }
    const [detail, list] = await Promise.all([
      this.call('GET /api/admin/tests/:id', { params: { id: test.id } }),
      this.call('GET /api/admin/tests/:id/questions', { params: { id: test.id } }),
    ]);
    return { test: detail.test, questions: list.questions };
  }

  /** Adds a candidate by hand, as an admin would. `link` is the path of their personal link (/c/…). */
  async addCandidate(testId: number, input: Partial<CandidateInput> = {}): Promise<SeededCandidate> {
    const n = nextId();
    const { candidate } = await this.call('POST /api/admin/tests/:id/candidates', {
      params: { id: testId },
      body: { name: `Candidate ${n}`, email: `candidate${n}@example.com`, ...input },
    });
    const link = new URL(candidate.inviteUrl).pathname;
    return { candidate, link, inviteToken: link.split('/').pop()! };
  }

  results(testId: number): Promise<ResultsResponse> {
    return this.call('GET /api/admin/tests/:id/results', { params: { id: testId } });
  }

  report(attemptId: number): Promise<AttemptReport> {
    return this.call('GET /api/admin/attempts/:id', { params: { id: attemptId } });
  }

  /** Waits until no submitted attempt of the test is waiting for the automatic grader any more. */
  async waitUntilGraded(testId: number, timeoutMs = 90_000): Promise<ResultsResponse> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const results = await this.results(testId);
      if (results.stats.gradingPending === 0) return results;
      if (Date.now() > deadline) {
        throw new Error(`Test ${testId}: ${results.stats.gradingPending} attempts were still being graded`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

export interface SeedTestOptions extends Partial<TestInput> {
  questions?: readonly QuestionInput[];
  publish?: boolean;
  proctoring?: Partial<ProctoringSettings>;
}

export interface SeededTest {
  test: TestDetail;
  questions: Question[];
}

export interface SeededCandidate {
  candidate: Candidate;
  /** Path of the personal link, e.g. /c/AbC…  */
  link: string;
  inviteToken: string;
}

/** Proctoring rules all switched off, for tests that are about something else. */
export const NO_PROCTORING: ProctoringSettings = {
  detectTabSwitch: false,
  requireFullscreen: false,
  blockMultipleMonitors: false,
  blockCopyPaste: false,
  desktopOnly: false,
  maxViolations: 0,
};

/** A program that solves SAMPLE_CODING, and one that fails its hidden test cases. */
export const CORRECT_SUM_PROGRAM = 'a, b = map(int, input().split())\nprint(a + b)\n';
export const WRONG_SUM_PROGRAM = 'a, b = map(int, input().split())\nprint(a * b)\n';

export const SAMPLE_MCQ_SINGLE: QuestionInput = {
  type: 'mcq',
  title: 'Capital city',
  body: 'What is the capital of India?',
  marks: 2,
  negativeMarks: 0.5,
  options: [{ text: 'Mumbai' }, { text: 'New Delhi' }, { text: 'Kolkata' }, { text: 'Chennai' }],
  correctOptionIndexes: [1],
};

export const SAMPLE_MCQ_MULTI: QuestionInput = {
  type: 'mcq',
  title: 'Even numbers',
  body: 'Select **all** the even numbers.',
  marks: 3,
  options: [{ text: 'Seven' }, { text: 'Four' }, { text: 'Ten' }, { text: 'Nine' }],
  correctOptionIndexes: [1, 2],
};

export const SAMPLE_SUBJECTIVE: QuestionInput = {
  type: 'subjective',
  title: 'Deadlock',
  body: 'Explain what a deadlock is and name one way to prevent it.',
  marks: 5,
  modelAnswer: 'Two or more threads wait for each other forever; prevent it with a fixed lock order.',
};

/** 2 × 3 = 6 but 2 + 3 = 5, and 2 × 2 = 2 + 2: WRONG_SUM_PROGRAM passes exactly one of the three cases. */
export const SAMPLE_CODING: QuestionInput = {
  type: 'coding',
  title: 'Sum of two numbers',
  body: 'Read two integers from one line and print their sum.',
  marks: 10,
  starterCode: '# Read two integers and print their sum\n',
  timeLimitMs: 5000,
  testCases: [
    { input: '2 2\n', expectedOutput: '4\n', isSample: true },
    { input: '2 3\n', expectedOutput: '5\n', isSample: false },
    { input: '-7 10\n', expectedOutput: '3\n', isSample: false },
  ],
};

/** One question of every kind: 20 marks in total. */
export const SAMPLE_QUESTIONS: readonly QuestionInput[] = [
  SAMPLE_MCQ_SINGLE,
  SAMPLE_MCQ_MULTI,
  SAMPLE_SUBJECTIVE,
  SAMPLE_CODING,
];

let counter = 0;
/** Unique within a run and across runs against a reused database. */
function nextId(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter}`;
}
