/**
 * Test doubles for the exam session: a small model of the attempt API, a transport whose answers the test
 * releases one by one, an in-memory Storage, and builders for an exam payload.
 *
 *   const h = createSessionHarness();
 *   h.session.start();
 *   await h.transport.respond();          // the first sync
 *   h.session.selectOption(1, 'b');
 *   h.adapter.advance(0);                 // timers run on the FakeAdapter's virtual clock
 *   await h.transport.respond();
 */
import { EXAM, LIMITS, type AttemptStatus, type SubmitReason } from '../../../../../../shared/constants';
import { canUpgradeEventType, eventDef, isEventEnabled } from '../../../../../../shared/proctor';
import { syncSchema } from '../../../../../../shared/schemas';
import { isAnswered } from '../../../../../../shared/scoring';
import type {
  ExamAnswerState,
  ExamPayload,
  ExamQuestion,
  ProctorEventInput,
  ProctoringSettings,
  SubmitResponse,
  SyncAnswer,
  SyncRequest,
  SyncResponse,
} from '../../../../../../shared/types';
import { ApiError } from '../../../../lib/api';
import { createExamSession } from '../session/session';
import type {
  ExamSession,
  ExamSessionOptions,
  ExamTransport,
  RequestOptions,
  StorageLike,
} from '../session/types';
import { FakeAdapter, flushPromises } from './fake-adapter';

export const PROCTORING_OFF: ProctoringSettings = {
  detectTabSwitch: false,
  requireFullscreen: false,
  blockMultipleMonitors: false,
  blockCopyPaste: false,
  desktopOnly: false,
  maxViolations: 0,
};

/** Four questions: single choice (1), multiple choice (2), subjective (3), coding (4). */
export const TEST_QUESTIONS: ExamQuestion[] = [
  {
    id: 1,
    type: 'mcq',
    section: 'Aptitude',
    title: 'Single choice',
    body: 'Pick one.',
    marks: 1,
    negativeMarks: 0,
    multiSelect: false,
    options: [
      { id: 'a', text: 'A' },
      { id: 'b', text: 'B' },
      { id: 'c', text: 'C' },
    ],
  },
  {
    id: 2,
    type: 'mcq',
    section: 'Aptitude',
    title: 'Multiple choice',
    body: 'Pick all that apply.',
    marks: 2,
    negativeMarks: 0.5,
    multiSelect: true,
    options: [
      { id: 'p', text: 'P' },
      { id: 'q', text: 'Q' },
      { id: 'r', text: 'R' },
    ],
  },
  {
    id: 3,
    type: 'subjective',
    section: 'Writing',
    title: 'Essay',
    body: 'Explain.',
    marks: 5,
    maxWords: 200,
  },
  {
    id: 4,
    type: 'coding',
    section: 'Coding',
    title: 'Two sum',
    body: 'Write two_sum.',
    marks: 10,
    starterCode: 'def two_sum(nums, target):\n    pass\n',
    timeLimitMs: 10_000,
    sampleCases: [{ input: '1 2\n3\n', expectedOutput: '0 1\n' }],
  },
];

export interface ExamOverrides extends Partial<Omit<ExamPayload, 'answers' | 'test'>> {
  proctoring?: Partial<ProctoringSettings>;
  answers?: Record<number, Partial<ExamAnswerState>>;
  /** Minutes on the clock at `serverNow`. Default 60. */
  minutesLeft?: number;
}

/** An exam payload as the server would send it at `serverNow`. */
export function makeExam(serverNow: number, overrides: ExamOverrides = {}): ExamPayload {
  const { proctoring, answers: answerOverrides, minutesLeft = 60, ...rest } = overrides;
  const questions = rest.questions ?? TEST_QUESTIONS;
  const answers: Record<number, ExamAnswerState> = {};
  for (const question of questions) {
    answers[question.id] = {
      response: null,
      flagged: false,
      visited: false,
      seq: 0,
      timeSpentMs: 0,
      ...answerOverrides?.[question.id],
    };
  }
  const settings = { ...PROCTORING_OFF, ...proctoring };
  const deadlineAt = rest.deadlineAt ?? serverNow + minutesLeft * 60_000;
  return {
    attemptId: 77,
    status: 'in_progress',
    submitReason: null,
    candidate: { name: 'Asha Rao', email: 'asha@example.com' },
    test: { title: 'Campus Test', instructions: '', durationMinutes: 60, proctoring: settings },
    questions,
    startedAt: serverNow,
    serverNow,
    violationCount: 0,
    maxViolations: settings.maxViolations,
    appName: 'Campus Testing Platform',
    ...rest,
    deadlineAt,
    remainingMs: Math.max(0, deadlineAt - serverNow),
    answers,
  };
}

export function apiError(status: number, code: string, message: string, retryAfterMs?: number): ApiError {
  return new ApiError({ status, code, message, retryAfterMs });
}

export function networkError(): ApiError {
  return apiError(
    0,
    'network_error',
    'Could not reach the server. Check your internet connection and try again.',
  );
}

/** The attempt API as far as the client can tell: seq rules, event upserts, violation counting, endings. */
export class FakeServer {
  /** Server clock minus the candidate's wall clock. */
  offsetMs = 0;
  status: AttemptStatus;
  submitReason: SubmitReason | null;
  submittedAt: number | null = null;
  deadlineAt: number;
  maxViolations: number;
  violationCount: number;
  proctoring: ProctoringSettings;
  answers = new Map<number, SyncAnswer>();
  timeSpentMs = new Map<number, number>();
  events = new Map<string, ProctorEventInput>();
  /** Events are neither stored nor acknowledged. The real server acknowledges every event it is sent. */
  ignoreEvents = false;
  /** What a request gets once the attempt has ended: a response that says so, or 409. */
  afterEnd: 'status' | 'conflict' = 'status';
  log: Array<{ kind: 'sync' | 'submit' | 'fetchExam'; body: SyncRequest | null }> = [];

  constructor(
    /** The server's clock follows this adapter's wall clock. Replaced when a test reloads the page. */
    public adapter: FakeAdapter,
    private readonly exam: ExamPayload,
  ) {
    this.status = exam.status;
    this.submitReason = exam.submitReason;
    this.deadlineAt = exam.deadlineAt;
    this.maxViolations = exam.maxViolations;
    this.violationCount = exam.violationCount;
    this.proctoring = exam.test.proctoring;
    this.offsetMs = exam.serverNow - adapter.wall;
    for (const [id, answer] of Object.entries(exam.answers)) {
      this.answers.set(Number(id), {
        questionId: Number(id),
        response: answer.response,
        flagged: answer.flagged,
        visited: answer.visited,
        seq: answer.seq,
      });
      this.timeSpentMs.set(Number(id), answer.timeSpentMs);
    }
  }

  now(): number {
    return this.adapter.wall + this.offsetMs;
  }

  end(reason: SubmitReason): void {
    if (this.status === 'submitted') return;
    this.status = 'submitted';
    this.submitReason = reason;
    // Nothing is recorded as submitted after the deadline.
    this.submittedAt = reason === 'time_expired' ? this.deadlineAt : Math.min(this.now(), this.deadlineAt);
  }

  handle(kind: 'sync' | 'submit', body: SyncRequest): SyncResponse | SubmitResponse {
    this.log.push({ kind, body: structuredClone(body) });
    // What the real server checks before it looks at the attempt: every request of every test has to pass.
    const json = JSON.stringify(body);
    if (new TextEncoder().encode(json).length > LIMITS.jsonBodyMaxBytes) {
      throw apiError(413, 'payload_too_large', 'The request is too large.');
    }
    const parsed = syncSchema.safeParse(JSON.parse(json));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw apiError(400, 'validation_error', `${issue?.path.join('.')}: ${issue?.message}`);
    }
    // Lazy expiry, as the server does it before every request.
    if (this.status === 'in_progress' && this.now() > this.deadlineAt + EXAM.submitGraceMs) {
      this.end('time_expired');
    }
    if (this.status === 'submitted' && this.afterEnd === 'conflict') {
      throw apiError(409, 'invalid_attempt_state', 'This attempt is not in progress.');
    }
    // Every event is acknowledged, stored or not, so that the browser stops sending it.
    const ackedEventIds = this.ignoreEvents ? [] : [...new Set((body.events ?? []).map((event) => event.id))];
    // A request that arrives after the end stores nothing and acknowledges no answers.
    const wasRunning = this.status === 'in_progress';
    if (wasRunning) {
      for (const answer of body.answers ?? []) {
        const current = this.answers.get(answer.questionId);
        if (!current || answer.seq > current.seq)
          this.answers.set(answer.questionId, structuredClone(answer));
      }
      for (const [id, spent] of Object.entries(body.timeSpentMs ?? {})) {
        this.timeSpentMs.set(Number(id), Math.max(this.timeSpentMs.get(Number(id)) ?? 0, spent));
      }
      for (const event of body.events ?? []) {
        if (this.ignoreEvents || !isEventEnabled(event.type, this.proctoring)) continue;
        const known = this.events.get(event.id);
        if (known) {
          // A "still open" record that arrives after the end of the episode is stale and changes nothing.
          const stale = event.durationMs == null && known.durationMs != null;
          this.events.set(event.id, {
            ...known,
            // The type only moves along shared/proctor's upgrade path (focus_lost → tab_switch).
            type: canUpgradeEventType(known.type, event.type) ? event.type : known.type,
            durationMs: event.durationMs ?? known.durationMs,
            meta: stale ? known.meta : (event.meta ?? known.meta),
          });
          continue;
        }
        if (this.events.size >= LIMITS.maxEventsPerAttempt) continue;
        this.events.set(event.id, structuredClone(event));
        if (eventDef(event.type).severity === 'violation') this.violationCount += 1;
      }
      if (this.maxViolations > 0 && this.violationCount >= this.maxViolations) this.end('violation_limit');
      // A submit that arrives at or after the deadline is the time running out, whoever sent it.
      if (kind === 'submit') this.end(this.now() >= this.deadlineAt ? 'time_expired' : 'candidate');
    }
    const ackedSeqs: Record<number, number> = {};
    if (wasRunning) {
      for (const answer of body.answers ?? []) {
        ackedSeqs[answer.questionId] = this.answers.get(answer.questionId)?.seq ?? 0;
      }
    }
    const now = this.now();
    const response: SyncResponse = {
      status: this.status,
      submitReason: this.submitReason,
      serverNow: now,
      deadlineAt: this.deadlineAt,
      remainingMs: Math.max(0, this.deadlineAt - now),
      violationCount: this.violationCount,
      maxViolations: this.maxViolations,
      ackedSeqs,
      ackedEventIds,
    };
    if (kind !== 'submit') return response;
    const starter = (id: number) => {
      const question = this.exam.questions.find((candidate) => candidate.id === id);
      return question?.type === 'coding' ? question.starterCode : '';
    };
    return {
      ...response,
      status: 'submitted',
      submittedAt: this.submittedAt ?? now,
      answeredCount: [...this.answers.values()].filter((answer) =>
        isAnswered(answer.response, starter(answer.questionId)),
      ).length,
      questionCount: this.exam.questions.length,
    };
  }

  /** What GET /api/attempt (or a new start) would return now. */
  payload(): ExamPayload {
    this.log.push({ kind: 'fetchExam', body: null });
    const now = this.now();
    const answers: Record<number, ExamAnswerState> = {};
    for (const question of this.exam.questions) {
      const answer = this.answers.get(question.id);
      answers[question.id] = {
        response: answer?.response ?? null,
        flagged: answer?.flagged ?? false,
        visited: answer?.visited ?? false,
        seq: answer?.seq ?? 0,
        timeSpentMs: this.timeSpentMs.get(question.id) ?? 0,
      };
    }
    return {
      ...this.exam,
      status: this.status,
      submitReason: this.submitReason,
      answers,
      serverNow: now,
      deadlineAt: this.deadlineAt,
      remainingMs: Math.max(0, this.deadlineAt - now),
      violationCount: this.violationCount,
      maxViolations: this.maxViolations,
    };
  }
}

export interface TransportCall {
  kind: 'sync' | 'submit' | 'fetchExam';
  body: SyncRequest | null;
  options: RequestOptions | undefined;
  settled: boolean;
  /** The page gave the request up (timeout, teardown). The server may still receive it. */
  aborted: boolean;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/** Records every call and answers it only when the test says so. */
export class FakeTransport implements ExamTransport {
  calls: TransportCall[] = [];
  /** The most requests that were ever waiting at once, keepalive flushes not counted. */
  maxInFlight = 0;

  constructor(readonly server: FakeServer) {}

  private call<T>(
    kind: TransportCall['kind'],
    body: SyncRequest | null,
    options?: RequestOptions,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const call: TransportCall = {
        kind,
        body: body ? structuredClone(body) : null,
        options,
        settled: false,
        aborted: false,
        resolve: (value) => {
          call.settled = true;
          resolve(value as T);
        },
        reject: (error) => {
          call.settled = true;
          reject(error);
        },
      };
      // Like fetch: an aborted request rejects at once, whatever happens to it on the way.
      options?.signal?.addEventListener('abort', () => {
        if (call.settled) return;
        call.aborted = true;
        const reason: unknown = options.signal?.reason;
        const timedOut = reason instanceof Error && reason.name === 'TimeoutError';
        call.reject(timedOut ? networkError() : new DOMException('The request was aborted', 'AbortError'));
      });
      this.calls.push(call);
      const waiting = this.calls.filter((other) => !other.settled && !other.options?.keepalive).length;
      this.maxInFlight = Math.max(this.maxInFlight, waiting);
    });
  }

  sync = (body: SyncRequest, options?: RequestOptions) => this.call<SyncResponse>('sync', body, options);
  submit = (body: SyncRequest, options?: RequestOptions) =>
    this.call<SubmitResponse>('submit', body, options);
  fetchExam = (options?: RequestOptions) => this.call<ExamPayload>('fetchExam', null, options);

  /** Requests that have not been answered (keepalive flushes included). */
  get pending(): TransportCall[] {
    return this.calls.filter((call) => !call.settled);
  }

  get last(): TransportCall {
    const call = this.calls.at(-1);
    if (!call) throw new Error('No request was sent');
    return call;
  }

  private take(call?: TransportCall): TransportCall {
    const target = call ?? this.pending[0];
    if (!target) throw new Error('No request is waiting for an answer');
    return target;
  }

  /**
   * Lets the server answer the oldest waiting request (or the given one). A request the page has given up
   * still reaches the server, but its answer goes nowhere.
   */
  async respond(call?: TransportCall): Promise<TransportCall> {
    const target = this.take(call);
    if (target.aborted) {
      if (target.kind !== 'fetchExam') this.server.handle(target.kind, target.body as SyncRequest);
      return target;
    }
    try {
      target.resolve(
        target.kind === 'fetchExam'
          ? this.server.payload()
          : this.server.handle(target.kind, target.body as SyncRequest),
      );
    } catch (error) {
      target.reject(error);
    }
    await flushPromises();
    return target;
  }

  /** The request reaches the server, but its answer is lost. */
  async loseResponse(call?: TransportCall): Promise<void> {
    const target = this.take(call);
    if (target.kind !== 'fetchExam') this.server.handle(target.kind, target.body as SyncRequest);
    target.reject(networkError());
    await flushPromises();
  }

  async fail(error: unknown = networkError(), call?: TransportCall): Promise<void> {
    this.take(call).reject(error);
    await flushPromises();
  }

  /** Answers requests until none is waiting. */
  async drain(limit = 50): Promise<void> {
    for (let i = 0; i < limit && this.pending.length > 0; i += 1) await this.respond();
  }
}

export class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  /** setItem throws, as when the quota is used up. */
  failWrites = false;
  /** getItem throws, as when the browser blocks storage. */
  failReads = false;
  writes = 0;

  get length(): number {
    return this.data.size;
  }
  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    if (this.failReads) throw new DOMException('The operation is insecure.', 'SecurityError');
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    this.writes += 1;
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  /** The parsed value of a key, or null. */
  json<T = Record<string, unknown>>(key: string): T | null {
    const text = this.data.get(key);
    return text === undefined ? null : (JSON.parse(text) as T);
  }
  dump(): string {
    return JSON.stringify([...this.data.entries()]);
  }
}

export interface HarnessOptions extends ExamOverrides {
  adapter?: FakeAdapter;
  storage?: MemoryStorage | null;
  /** Reuse a server (a reload, a second tab). Its current state becomes the payload. */
  server?: FakeServer;
  /** Server clock minus the candidate's wall clock. Default 0. */
  serverOffsetMs?: number;
  session?: Partial<ExamSessionOptions>;
}

export interface SessionHarness {
  adapter: FakeAdapter;
  server: FakeServer;
  transport: FakeTransport;
  storage: MemoryStorage | null;
  exam: ExamPayload;
  session: ExamSession;
  tokenSpent: { count: number };
  snap(): ReturnType<ExamSession['getSnapshot']>;
  /** start() and the answer to the first sync. */
  startAndSync(): Promise<void>;
  /** Lets virtual time pass in steps and, unless `respond` is false, answers requests as they appear. */
  run(ms: number, options?: { respond?: boolean; stepMs?: number }): Promise<void>;
}

/**
 * A session wired to fakes. The adapter has no Web Locks unless one is passed in, so start() makes the tab
 * the primary one synchronously.
 */
export function createSessionHarness(options: HarnessOptions = {}): SessionHarness {
  const {
    adapter = new FakeAdapter().withoutLocks(),
    storage = new MemoryStorage(),
    server: existingServer,
    serverOffsetMs = 0,
    session: sessionOptions,
    ...examOverrides
  } = options;
  if (existingServer) existingServer.adapter = adapter;
  const exam = existingServer
    ? existingServer.payload()
    : makeExam(adapter.wall + serverOffsetMs, examOverrides);
  const server = existingServer ?? new FakeServer(adapter, exam);
  if (existingServer) server.log.pop();
  const transport = new FakeTransport(server);
  const tokenSpent = { count: 0 };
  const session = createExamSession({
    exam,
    transport,
    adapter,
    storage,
    // Tests ask for exact retry delays: the upper end of the jitter range.
    random: () => 1,
    onTokenSpent: () => {
      tokenSpent.count += 1;
    },
    ...sessionOptions,
  });
  return {
    adapter,
    server,
    transport,
    storage,
    exam,
    session,
    tokenSpent,
    snap: () => session.getSnapshot(),
    async startAndSync() {
      session.start();
      adapter.advance(0);
      await flushPromises();
      await transport.respond();
    },
    async run(ms, { respond = true, stepMs = 500 } = {}) {
      for (let left = ms; left > 0; left -= stepMs) {
        adapter.advance(Math.min(stepMs, left));
        await flushPromises();
        // An answer can make the next request due at once (a follow-up batch, a change that waited).
        for (let round = 0; respond && round < 20 && transport.pending.length > 0; round += 1) {
          await transport.drain();
          adapter.advance(0);
          await flushPromises();
        }
      }
    },
  };
}

/**
 * The page is reloaded (or closed and opened again): a new session starts from what the server has, the same
 * storage and a clock that starts over. The old page gets its `pagehide` first, as in a browser; its last
 * request is left unanswered. With `crash` the old page simply stops existing.
 */
export function reloadHarness(
  previous: SessionHarness,
  options: HarnessOptions & { crash?: boolean } = {},
): SessionHarness {
  const { crash = false, ...rest } = options;
  if (!crash) previous.adapter.emit('window', 'pagehide', { persisted: false });
  const adapter = rest.adapter ?? new FakeAdapter(previous.adapter.profile).withoutLocks();
  adapter.wall = previous.adapter.wall;
  adapter.navType = 'reload';
  previous.adapter.closeTab();
  return createSessionHarness({ storage: previous.storage, server: previous.server, ...rest, adapter });
}
