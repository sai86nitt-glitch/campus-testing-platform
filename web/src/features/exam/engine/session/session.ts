/**
 * The exam session: a framework-free store for one attempt. It owns the answers, the clock, saving, recovery
 * after a reload, the endings and the proctor; the screens subscribe to its snapshot and call its actions.
 *
 * How the pieces fit:
 * - Every change raises the question's `seq` and is written to the localStorage mirror at once. A sync sends
 *   what the server has not acknowledged; an acknowledgement removes it from the mirror.
 * - One request is in flight at a time (sync, submit, or the reload of the attempt after taking over from a
 *   second tab). The only exception is the keepalive flush on pagehide, which cannot wait.
 * - One timer decides when the next request goes out: when a change is due, at the heartbeat, or after the
 *   retry delay. A one-second tick drives the countdown and the time spent per question.
 * - The server is the clock. Each response re-anchors the estimate of server time; between responses it
 *   advances with the monotonic clock. The candidate's wall clock is only consulted to notice that the
 *   computer slept, and then the server is asked before anything is decided.
 */
import { EXAM, LIMITS } from '../../../../../../shared/constants';
import { eventDef } from '../../../../../../shared/proctor';
import { isAnswered } from '../../../../../../shared/scoring';
import type {
  AnswerResponse,
  ExamPayload,
  ExamQuestion,
  ProctorEventInput,
  SubmitResponse,
  SyncAnswer,
  SyncRequest,
  SyncResponse,
} from '../../../../../../shared/types';
import { ApiError, isApiError } from '../../../../lib/api';
import {
  SUPERSEDED_TEXT,
  connectionText,
  endedText,
  noticeText,
  overlayText,
  submitRetryText,
  timeWarningText,
  violationText,
  warningConsequence,
  warningTitle,
} from '../messages';
import { createProctor } from '../proctor/proctor';
import type { AdapterEvent, ProctorEmitInfo, ProctorState } from '../proctor/types';
import { createMirror, responseProblem, utf8Length, type MirrorData } from './mirror';
import type {
  AnswerState,
  ChangeResult,
  ClockSnapshot,
  EndedState,
  ExamSession,
  ExamSessionOptions,
  ExamSnapshot,
  FailureState,
  ProctorNotice,
  SessionStatus,
  TimeWarning,
  ViolationWarning,
} from './types';

/** Timings and budgets that shared/constants.ts does not define. */
export const SESSION_TUNING = {
  /** Countdown and time accounting. */
  tickMs: 1_000,
  /** Retry delays double from the base up to the maximum; each is then scaled to 50–100 % (jitter). */
  retryBaseMs: 1_000,
  retryMaxMs: 30_000,
  /** A request without an answer for this long counts as failed, so that it cannot block the next one. */
  requestTimeoutMs: 20_000,
  /** Body budget of one sync: half of the server's JSON limit. More than that is split over requests. */
  syncBodyBytes: LIMITS.jsonBodyMaxBytes / 2,
  /** Browsers refuse keepalive bodies over 64 KiB. */
  keepaliveBodyBytes: 60_000,
  /** A longer gap between two ticks of a visible page means the computer slept: it is not counted. */
  maxCountedGapMs: 5_000,
  /** The wall clock running this far ahead of the monotonic clock means the monotonic one stood still. */
  clockJumpMs: 2_000,
  /** An event the server leaves unacknowledged this often is dropped (rule off, or the per-attempt cap). */
  unackedEventSends: 3,
  /**
   * When this page's clock reaches zero but the server's still shows more than this, the page's clock was
   * wrong and the candidate gets the time back. A smaller difference is waited out before the submit.
   */
  expiryMarginMs: 1_000,
} as const;

/** The schema's upper bound for a time total. */
const MAX_TIME_MS = 48 * 3_600_000;

interface Answer {
  response: AnswerResponse | null;
  flagged: boolean;
  visited: boolean;
  seq: number;
  ackedSeq: number;
}

interface QueuedEvent {
  event: ProctorEventInput;
  /** Raised whenever the event is replaced, so that an acknowledgement of an older record does not remove it. */
  rev: number;
  /** The server has stored a record of this event, so its violation is in the server's count. */
  stored: boolean;
  sends: number;
}

interface Batch {
  body: SyncRequest;
  answers: Map<number, number>;
  times: Map<number, number>;
  events: Map<string, number>;
  /** Not everything fitted: another request has to follow. */
  more: boolean;
}

interface InFlight {
  kind: 'sync' | 'submit' | 'refresh';
  batch: Batch | null;
  sentMono: number;
  controller: AbortController | null;
  timer: unknown;
}

const OK: ChangeResult = { ok: true };

function sameResponse(a: AnswerResponse | null, b: AnswerResponse | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.type === 'mcq' && b.type === 'mcq') {
    return (
      a.selectedOptionIds.length === b.selectedOptionIds.length &&
      a.selectedOptionIds.every((id, index) => id === b.selectedOptionIds[index])
    );
  }
  if (a.type === 'subjective' && b.type === 'subjective') return a.text === b.text;
  if (a.type === 'coding' && b.type === 'coding') return a.code === b.code;
  return false;
}

function isRetryable(error: unknown): boolean {
  // Anything that is not an answer from our API is treated as a passing problem.
  if (!(error instanceof ApiError)) return true;
  if (error.code === 'network_error' || error.code === 'unexpected_response') return true;
  return error.status === 0 || error.status >= 500 || error.status === 429 || error.status === 408;
}

function timeoutReason(): unknown {
  // The API client reports an abort with this name as a network error, not as a cancellation.
  return typeof DOMException === 'function'
    ? new DOMException('The request took too long', 'TimeoutError')
    : Object.assign(new Error('The request took too long'), { name: 'TimeoutError' });
}

export function createExamSession(options: ExamSessionOptions): ExamSession {
  const { exam, transport, adapter } = options;
  const random = options.random ?? Math.random;
  const tuning = SESSION_TUNING;
  const questions = exam.questions;
  const order = questions.map((question) => question.id);
  const questionById = new Map(questions.map((question) => [question.id, question]));
  const indexById = new Map(order.map((id, index) => [id, index]));
  const mirror = createMirror(options.storage, exam.attemptId, questions, adapter.wallNow());

  // ───────────────────────────── state ─────────────────────────────

  let status: SessionStatus = exam.status === 'submitted' ? 'submitted' : 'active';
  let started = false;
  let ended: EndedState | null = null;
  let failure: FailureState | null = null;

  const answers = new Map<number, Answer>();
  const time = new Map<number, number>();
  const ackedTime = new Map<number, number>();
  let currentId: number | null = order[0] ?? null;
  let queue: QueuedEvent[] = [];
  let rev = 0;
  let localBackup = options.storage !== null;

  let serverViolations = exam.violationCount;
  let maxViolations = exam.maxViolations;
  let warning: ViolationWarning | null = null;
  let notice: ProctorNotice | null = null;
  let timeWarning: TimeWarning | null = null;

  let deadlineAt = exam.deadlineAt;
  let anchor = {
    server: exam.serverNow,
    mono: options.receivedAt?.mono ?? adapter.now(),
    wall: options.receivedAt?.wall ?? adapter.wallNow(),
  };
  const armedWarnings = new Set<number>(
    EXAM.warnAtMs.filter((threshold) => exam.deadlineAt - exam.serverNow > threshold),
  );

  let inFlight: InFlight | null = null;
  let failures = 0;
  let retryAt = 0;
  /** Earliest moment a change wants to be sent. */
  let dueAt: number | null = null;
  /** The same for typed text, pushed back by every keystroke. */
  let typingDueAt: number | null = null;
  let lastSentAt = -Infinity;
  let lastSavedAt: number | null = null;
  let offlineSince: number | null = null;
  let needsRefresh = false;
  let syncTimer: unknown = null;
  let tickTimer: unknown = null;
  let unsubscribers: Array<() => void> = [];

  let submitTrigger: 'candidate' | 'time_expired' | null = null;
  /**
   * The deadline this page knew when its clock reached zero, until the server has confirmed it. An admin often
   * extends the time in the very last seconds; a submit must not go out on a deadline that has just moved.
   */
  let unconfirmedExpiry: number | null = null;
  /**
   * The automatic submit is not sent before this moment (adapter.now()). The server records a submit that
   * arrives before the deadline as the candidate's own decision, and this page's clock can be a little ahead
   * of the server's (by up to half a round trip), so the submit waits until the server's clock has certainly
   * reached the deadline.
   */
  let submitNotBefore = 0;
  let submitAttempts = 0;

  let counting = false;
  let lastAccrual = adapter.now();

  for (const question of questions) {
    const stored = exam.answers[question.id];
    const seq = stored?.seq ?? 0;
    answers.set(question.id, {
      response: stored?.response ?? null,
      flagged: stored?.flagged ?? false,
      visited: stored?.visited ?? false,
      seq,
      ackedSeq: seq,
    });
    const spent = Math.max(0, Math.floor(stored?.timeSpentMs ?? 0));
    time.set(question.id, spent);
    ackedTime.set(question.id, spent);
  }

  // ───────────────────────────── proctor ─────────────────────────────

  const resumed = options.resumed ?? exam.serverNow - exam.startedAt > 1_000;
  const proctor = createProctor(
    {
      proctoring: exam.test.proctoring,
      attemptKey: String(exam.attemptId),
      resumed,
      keyboardLock: options.keyboardLock,
      currentQuestionId: () => currentId,
      onEvent: onProctorEvent,
      onStateChange: onProctorState,
    },
    adapter,
  );
  let proctorState: ProctorState = proctor.getState();

  const isLive = () => status === 'active' || status === 'submitting';
  const isPrimary = () => proctorState.role === 'primary';
  const canSync = () => started && isLive() && isPrimary();
  const isEditable = () => started && status === 'active' && isPrimary();
  const overlayBlock = () => (status === 'active' && started ? proctorState.block : null);

  // ───────────────────────────── snapshot ─────────────────────────────

  const listeners = new Set<() => void>();
  const clockListeners = new Set<() => void>();
  let snapshot: ExamSnapshot | null = null;
  let stale = true;
  const answerStates = new Map<number, AnswerState>();
  let answersRecord: Record<number, AnswerState> | null = null;
  const parts = new Map<string, { json: string; value: unknown }>();
  let clock: ClockSnapshot = clockFrom(deadlineAt - exam.serverNow);

  /** Marks the snapshot as outdated and tells the subscribers. */
  function touch(): void {
    stale = true;
    for (const listener of [...listeners]) listener();
  }

  /** Keeps the identity of a small nested object while its content is the same. */
  function keep<T>(slot: string, value: T): T {
    const json = JSON.stringify(value);
    const previous = parts.get(slot);
    if (previous && previous.json === json) return previous.value as T;
    parts.set(slot, { json, value });
    return value;
  }

  function refreshAnswerState(id: number): void {
    const answer = answers.get(id);
    const question = questionById.get(id);
    if (!answer || !question) return;
    const previous = answerStates.get(id);
    const next: AnswerState = {
      questionId: id,
      response: answer.response,
      flagged: answer.flagged,
      visited: answer.visited,
      answered: isAnswered(answer.response, question.type === 'coding' ? question.starterCode : ''),
      saved: answer.seq <= answer.ackedSeq,
    };
    if (
      previous &&
      previous.response === next.response &&
      previous.flagged === next.flagged &&
      previous.visited === next.visited &&
      previous.answered === next.answered &&
      previous.saved === next.saved
    ) {
      return;
    }
    answerStates.set(id, next);
    answersRecord = null;
  }

  function unstoredViolations(): number {
    let count = 0;
    for (const entry of queue) {
      if (!entry.stored && eventDef(entry.event.type).severity === 'violation') count += 1;
    }
    return count;
  }

  function connection(): ExamSnapshot['connection'] {
    if (!isLive()) return 'online';
    if (offlineSince !== null || (failures > 0 && !adapter.isOnline())) return 'offline';
    return failures > 0 ? 'reconnecting' : 'online';
  }

  function buildSnapshot(): ExamSnapshot {
    if (!answersRecord) {
      answersRecord = {};
      for (const id of order) answersRecord[id] = answerStates.get(id)!;
    }
    let answered = 0;
    let flagged = 0;
    let visited = 0;
    let unsaved = 0;
    for (const state of answerStates.values()) {
      if (state.answered) answered += 1;
      if (state.flagged) flagged += 1;
      if (state.visited) visited += 1;
      if (!state.saved) unsaved += 1;
    }
    const link = connection();
    const block = overlayBlock();
    const saveState =
      unsaved === 0 ? 'saved' : failures > 0 ? 'retrying' : inFlight ? 'saving' : ('unsaved' as const);
    const submitState =
      status === 'submitted'
        ? 'confirmed'
        : status !== 'submitting'
          ? 'idle'
          : failures > 0 && inFlight === null
            ? 'retrying'
            : 'sending';
    return {
      status,
      editable: isEditable(),
      answers: answersRecord,
      currentQuestionId: currentId,
      currentIndex: currentId === null ? -1 : (indexById.get(currentId) ?? -1),
      counts: keep('counts', { total: order.length, answered, flagged, visited }),
      save: keep('save', { state: saveState, lastSavedAt, unsavedCount: unsaved }),
      connection: link,
      connectionMessage: connectionText(link, localBackup),
      localBackup,
      deadlineAt,
      timeWarning,
      violations: keep('violations', {
        count: serverViolations + unstoredViolations(),
        limit: maxViolations,
      }),
      overlay: block
        ? keep('overlay', { kind: block, ...overlayText(block, proctorState.everFullscreen) })
        : null,
      warning,
      notice,
      submit: keep('submit', {
        state: submitState,
        trigger: submitTrigger,
        attempts: submitAttempts,
        error: status === 'submitting' && failures > 0 ? submitRetryText(localBackup) : null,
      }),
      ended,
      failure,
      supersededMessage: status === 'superseded' ? SUPERSEDED_TEXT : null,
    };
  }

  function getSnapshot(): ExamSnapshot {
    if (snapshot && !stale) return snapshot;
    const next = buildSnapshot();
    stale = false;
    if (snapshot) {
      const previous = snapshot;
      const keys = Object.keys(next) as Array<keyof ExamSnapshot>;
      if (keys.every((key) => previous[key] === next[key])) return previous;
    }
    snapshot = next;
    return next;
  }

  function clockFrom(remainingMs: number): ClockSnapshot {
    const remainingSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
    return { remainingSeconds, remainingMs: remainingSeconds * 1000, expired: remainingSeconds === 0 };
  }

  function updateClock(remainingMs: number): void {
    const next = clockFrom(remainingMs);
    if (next.remainingSeconds === clock.remainingSeconds) return;
    clock = next;
    for (const listener of [...clockListeners]) listener();
  }

  // ───────────────────────────── mirror ─────────────────────────────

  function mergeMirror(data: MirrorData): void {
    for (const id of order) {
      const answer = answers.get(id)!;
      const stored = data.answers[id];
      // Per question the higher seq wins: the mirror only beats the server with changes the server never saw.
      if (stored && stored.seq > answer.seq) {
        answer.response = stored.response;
        answer.flagged = stored.flagged;
        answer.visited = stored.visited;
        answer.seq = stored.seq;
      }
      const spent = data.timeSpentMs[id];
      if (spent !== undefined && spent > (time.get(id) ?? 0)) time.set(id, spent);
    }
    for (const stored of data.events) {
      if (queue.some((entry) => entry.event.id === stored.event.id)) continue;
      queue.push({ event: stored.event, rev: ++rev, stored: stored.stored, sends: 0 });
    }
    if (data.currentQuestionId !== null) currentId = data.currentQuestionId;
  }

  /** Writes what the server has not confirmed. Only the tab that runs the attempt writes. */
  function persist(): void {
    if (!isLive() || !isPrimary()) return;
    const data: MirrorData = {
      currentQuestionId: currentId,
      answers: {},
      timeSpentMs: {},
      events: queue.map((entry) => ({ event: entry.event, stored: entry.stored })),
    };
    for (const [id, answer] of answers) {
      if (answer.seq > answer.ackedSeq) {
        data.answers[id] = {
          response: answer.response,
          flagged: answer.flagged,
          visited: answer.visited,
          seq: answer.seq,
        };
      }
    }
    for (const [id, spent] of time) {
      const whole = Math.floor(spent);
      if (whole > (ackedTime.get(id) ?? 0)) data.timeSpentMs[id] = whole;
    }
    const written = mirror.save(data, adapter.wallNow());
    if (written !== localBackup) {
      localBackup = written;
      stale = true;
    }
  }

  // ───────────────────────────── clock and time per question ─────────────────────────────

  function serverNow(): { ms: number; trusted: boolean } {
    const mono = adapter.now() - anchor.mono;
    const wall = adapter.wallNow() - anchor.wall;
    // performance.now() stops during system sleep on some platforms. A wall clock that ran ahead is the sign;
    // it is believed for the display, but not for ending the test (the candidate can set it).
    if (wall - mono > tuning.clockJumpMs) return { ms: anchor.server + wall, trusted: false };
    return { ms: anchor.server + mono, trusted: true };
  }

  const getRemainingMs = () => Math.max(0, deadlineAt - serverNow().ms);

  /**
   * Adds the time since the last call to the current question, if the test was on screen during it, and
   * re-reads whether it is on screen now. Call it after every change of visibility, overlay or status, and
   * before the current question changes.
   */
  function settle(): void {
    const now = adapter.now();
    if (counting && currentId !== null) {
      const delta = Math.min(now - lastAccrual, tuning.maxCountedGapMs);
      if (delta > 0) time.set(currentId, Math.min(MAX_TIME_MS, (time.get(currentId) ?? 0) + delta));
    }
    lastAccrual = now;
    counting = isEditable() && !adapter.isHidden() && overlayBlock() === null;
  }

  function checkTimeWarnings(remainingMs: number): void {
    let crossed: number | null = null;
    for (const threshold of EXAM.warnAtMs) {
      if (remainingMs > threshold) {
        armedWarnings.add(threshold);
      } else if (armedWarnings.delete(threshold) && remainingMs > 0) {
        crossed = crossed === null ? threshold : Math.min(crossed, threshold);
      }
    }
    if (crossed !== null) {
      timeWarning = { thresholdMs: crossed, message: timeWarningText(crossed) };
      touch();
    } else if (timeWarning && remainingMs > timeWarning.thresholdMs) {
      // An admin extended the time past the warning that is on screen.
      timeWarning = null;
      touch();
    }
  }

  function tick(): void {
    if (!started || !isLive()) return;
    settle();
    const { ms, trusted } = serverNow();
    const remaining = deadlineAt - ms;
    updateClock(remaining);
    if (status !== 'active' || !isPrimary()) return;
    checkTimeWarnings(remaining);
    if (!trusted) {
      // Ask the server what time it is before believing the wall clock.
      requestSync(adapter.now());
      return;
    }
    if (remaining <= 0) beginSubmit('time_expired');
  }

  // ───────────────────────────── sync ─────────────────────────────

  function nextRunAt(now: number): number | null {
    if (!canSync() || inFlight) return null;
    if (failures > 0) return Math.max(retryAt, submitNotBefore);
    if (needsRefresh) return now;
    if (status === 'submitting') return Math.max(now, submitNotBefore);
    return Math.min(dueAt ?? Infinity, typingDueAt ?? Infinity, lastSentAt + EXAM.heartbeatMs);
  }

  function reschedule(): void {
    if (syncTimer !== null) {
      adapter.clearTimeout(syncTimer);
      syncTimer = null;
    }
    const now = adapter.now();
    const at = nextRunAt(now);
    if (at === null) return;
    syncTimer = adapter.setTimeout(
      () => {
        syncTimer = null;
        pump();
      },
      Math.max(0, at - now),
    );
  }

  function pump(): void {
    const now = adapter.now();
    const at = nextRunAt(now);
    if (at === null) return;
    if (at > now) reschedule();
    else send();
  }

  function requestSync(at: number): void {
    dueAt = dueAt === null ? at : Math.min(dueAt, at);
    reschedule();
  }

  /** Packs unacknowledged work into one request body. `strict` never exceeds the budget (keepalive). */
  function buildBatch(budgetBytes: number, strict: boolean): Batch {
    const batch: Batch = {
      body: { clientNow: adapter.wallNow(), currentQuestionId: currentId },
      answers: new Map(),
      times: new Map(),
      events: new Map(),
      more: false,
    };
    let bytes = 200;

    // Events first: they are small, and a violation must not wait behind large answers.
    const events: ProctorEventInput[] = [];
    for (const entry of queue) {
      const size = utf8Length(JSON.stringify(entry.event)) + 1;
      if (events.length >= LIMITS.maxEventsPerSync || bytes + size > budgetBytes) {
        batch.more = true;
        break;
      }
      events.push(entry.event);
      batch.events.set(entry.event.id, entry.rev);
      bytes += size;
    }
    if (events.length > 0) batch.body.events = events;

    const times: Record<number, number> = {};
    for (const [id, spent] of time) {
      const whole = Math.floor(spent);
      if (whole <= (ackedTime.get(id) ?? 0)) continue;
      times[id] = whole;
      batch.times.set(id, whole);
      bytes += 24;
    }
    if (batch.times.size > 0) batch.body.timeSpentMs = times;

    const list: SyncAnswer[] = [];
    for (const id of order) {
      const answer = answers.get(id)!;
      if (answer.seq <= answer.ackedSeq) continue;
      const item: SyncAnswer = {
        questionId: id,
        response: answer.response,
        flagged: answer.flagged,
        visited: answer.visited,
        seq: answer.seq,
      };
      const size = utf8Length(JSON.stringify(item)) + 1;
      const first = !strict && list.length === 0 && events.length === 0;
      if (list.length >= LIMITS.maxQuestionsPerTest || (bytes + size > budgetBytes && !first)) {
        batch.more = true;
        continue;
      }
      list.push(item);
      batch.answers.set(id, answer.seq);
      bytes += size;
    }
    if (list.length > 0) batch.body.answers = list;
    return batch;
  }

  function send(): void {
    if (needsRefresh) {
      launch('refresh', null);
      return;
    }
    settle();
    const batch = buildBatch(tuning.syncBodyBytes, false);
    // Final answers first: the submit request is the one that carries the last of them. When the clock ran
    // out, a sync goes first as well, to hear from the server that the deadline still stands.
    const ready = status === 'submitting' && !batch.more && unconfirmedExpiry === null;
    const kind = ready ? 'submit' : 'sync';
    dueAt = null;
    typingDueAt = null;
    lastSentAt = adapter.now();
    persist();
    launch(kind, batch);
  }

  function launch(kind: InFlight['kind'], batch: Batch | null): void {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const request: InFlight = { kind, batch, sentMono: adapter.now(), controller, timer: null };
    request.timer = adapter.setTimeout(() => {
      if (inFlight !== request) return;
      const reason = timeoutReason();
      controller?.abort(reason);
      onFailure(request, reason);
    }, tuning.requestTimeoutMs);
    inFlight = request;
    if (kind === 'submit') submitAttempts += 1;
    const requestOptions = { signal: controller?.signal };
    let promise: Promise<SyncResponse | SubmitResponse | ExamPayload>;
    try {
      promise =
        kind === 'refresh'
          ? transport.fetchExam(requestOptions)
          : kind === 'submit'
            ? transport.submit(batch!.body, requestOptions)
            : transport.sync(batch!.body, requestOptions);
    } catch (error) {
      promise = Promise.reject(error);
    }
    promise.then(
      (response) => onSuccess(request, response),
      (error: unknown) => onFailure(request, error),
    );
    touch();
  }

  function release(request: InFlight): boolean {
    // A request that timed out, or whose session was torn down, has no say any more.
    if (inFlight !== request) return false;
    adapter.clearTimeout(request.timer);
    inFlight = null;
    return true;
  }

  function onSuccess(request: InFlight, response: SyncResponse | SubmitResponse | ExamPayload): void {
    if (!release(request)) return;
    failures = 0;
    offlineSince = null;
    if (request.kind === 'refresh') {
      needsRefresh = false;
      mergeServer(response as ExamPayload, request.sentMono);
    } else {
      apply(response as SyncResponse, request.batch!, request.sentMono);
      if (request.batch!.more && isLive()) dueAt = adapter.now();
    }
    reschedule();
    touch();
  }

  function onFailure(request: InFlight, error: unknown): void {
    if (!release(request)) return;
    if (isApiError(error, 'session_superseded')) {
      endSuperseded();
      return;
    }
    if (isRetryable(error)) {
      failures += 1;
      const exponential = Math.min(tuning.retryMaxMs, tuning.retryBaseMs * 2 ** (failures - 1));
      const jittered = Math.round(exponential * (0.5 + random() * 0.5));
      const retryAfter = error instanceof ApiError ? (error.retryAfterMs ?? 0) : 0;
      retryAt = adapter.now() + Math.max(jittered, retryAfter);
      reschedule();
      touch();
      return;
    }
    const apiError = error as ApiError;
    if (apiError.code === 'invalid_attempt_state') {
      // The attempt is not in progress any more: the server ended it (or an earlier submit did arrive).
      finish({ reason: null, submittedAt: null, answeredCount: null, questionCount: null });
      return;
    }
    endFailed({ code: apiError.code, message: apiError.message });
  }

  /** Takes over what a sync or submit response says: clock, deadline, counts, acknowledgements, status. */
  function apply(response: SyncResponse, batch: Batch, sentMono: number): void {
    const now = adapter.now();
    // The server stamped its time somewhere between sending and receiving; the middle is the best guess.
    anchor = {
      server: response.serverNow + Math.max(0, now - sentMono) / 2,
      mono: now,
      wall: adapter.wallNow(),
    };
    deadlineAt = response.deadlineAt;
    serverViolations = response.violationCount;
    maxViolations = response.maxViolations;
    lastSavedAt = adapter.wallNow();

    let resend = false;
    for (const id of batch.answers.keys()) {
      const answer = answers.get(id)!;
      const acked = response.ackedSeqs[id];
      if (typeof acked !== 'number') continue;
      if (acked > answer.seq) {
        // The server holds a newer seq than anything here, so it ignored this write. This session holds the
        // valid token and is the only writer: move above the server's seq and send again.
        answer.seq = acked + 1;
        resend = true;
      } else {
        answer.ackedSeq = Math.max(answer.ackedSeq, acked);
      }
      refreshAnswerState(id);
    }
    for (const [id, spent] of batch.times) ackedTime.set(id, Math.max(ackedTime.get(id) ?? 0, spent));

    const acked = new Set(response.ackedEventIds);
    queue = queue.filter((entry) => {
      const sentRev = batch.events.get(entry.event.id);
      if (sentRev === undefined) return true;
      if (acked.has(entry.event.id)) {
        entry.stored = true;
        // Changed while the request was on its way (an episode ended): the newer record still has to go.
        return entry.rev !== sentRev;
      }
      entry.sends += 1;
      return entry.sends < tuning.unackedEventSends;
    });

    if (response.status === 'submitted') {
      const submitted = response as Partial<SubmitResponse>;
      finish({
        reason: response.submitReason,
        submittedAt: submitted.submittedAt ?? null,
        answeredCount: submitted.answeredCount ?? null,
        questionCount: submitted.questionCount ?? null,
      });
      return;
    }
    if (unconfirmedExpiry !== null) {
      const left = response.deadlineAt - serverNow().ms;
      if (left > 0 && (response.deadlineAt > unconfirmedExpiry || left > tuning.expiryMarginMs)) {
        // The time was extended while this page counted down to the old deadline, or this page's clock was
        // well ahead of the server's: the test goes on, and the countdown now follows the server again.
        status = 'active';
        submitTrigger = null;
      } else {
        // The server stamped `serverNow` before the response travelled here, so a submit sent this long
        // after its arrival cannot reach the server before the deadline.
        submitNotBefore = now + Math.max(0, response.deadlineAt - response.serverNow);
      }
      unconfirmedExpiry = null;
    }
    persist();
    if (resend) dueAt = now;
    const remaining = deadlineAt - serverNow().ms;
    updateClock(remaining);
    if (status === 'active') checkTimeWarnings(remaining);
  }

  /** After taking over from another tab: what that tab saved is newer than what this one loaded. */
  function mergeServer(payload: ExamPayload, sentMono: number): void {
    const now = adapter.now();
    anchor = {
      server: payload.serverNow + Math.max(0, now - sentMono) / 2,
      mono: now,
      wall: adapter.wallNow(),
    };
    deadlineAt = payload.deadlineAt;
    serverViolations = payload.violationCount;
    maxViolations = payload.maxViolations;
    for (const id of order) {
      const stored = payload.answers[id];
      const answer = answers.get(id)!;
      if (!stored) continue;
      if (stored.seq >= answer.seq) {
        answer.response = stored.response;
        answer.flagged = stored.flagged;
        answer.visited = stored.visited;
        answer.seq = stored.seq;
        answer.ackedSeq = stored.seq;
      }
      const spent = Math.max(0, Math.floor(stored.timeSpentMs));
      if (spent > (time.get(id) ?? 0)) time.set(id, spent);
      ackedTime.set(id, Math.max(ackedTime.get(id) ?? 0, spent));
      refreshAnswerState(id);
    }
    if (payload.status === 'submitted') {
      finish({ reason: payload.submitReason, submittedAt: null, answeredCount: null, questionCount: null });
      return;
    }
    persist();
  }

  function flushOnPageHide(event: AdapterEvent): void {
    if (!started) return;
    // Open episodes are closed first, so that their duration travels with this last request.
    proctor.handlePageHide(event.persisted === true);
    if (!canSync()) return;
    settle();
    persist();
    const batch = buildBatch(tuning.keepaliveBodyBytes, true);
    const sentMono = adapter.now();
    try {
      // fetch with keepalive, not sendBeacon: a beacon cannot carry the Authorization header.
      transport.sync(batch.body, { keepalive: true }).then(
        (response) => {
          // Only reached when the page survived (back/forward cache, or "Leave site?" was cancelled).
          if (!canSync()) return;
          apply(response, batch, sentMono);
          reschedule();
          touch();
        },
        () => undefined,
      );
    } catch {
      // The mirror has it.
    }
  }

  // ───────────────────────────── endings ─────────────────────────────

  function detach(): void {
    // First, because stopping the proctor ends open episodes, and recording them schedules a sync.
    proctor.stop();
    if (syncTimer !== null) adapter.clearTimeout(syncTimer);
    syncTimer = null;
    if (tickTimer !== null) adapter.clearInterval(tickTimer);
    tickTimer = null;
    for (const unsubscribe of unsubscribers) unsubscribe();
    unsubscribers = [];
    if (inFlight) {
      adapter.clearTimeout(inFlight.timer);
      inFlight.controller?.abort();
      inFlight = null;
    }
    counting = false;
  }

  function leaveFullscreen(): void {
    if (!adapter.isFullscreen()) return;
    adapter.exitFullscreen().catch(() => undefined);
  }

  function finish(result: Omit<EndedState, 'message'>): void {
    settle();
    status = 'submitted';
    // The reason is the server's record, the same one the organisers see: a submit that reached the server
    // at or after the deadline is "time ran out", whoever sent it.
    ended = { ...result, message: endedText(result.reason, maxViolations) };
    warning = null;
    notice = null;
    timeWarning = null;
    // Confirmed by the server: nothing is left to recover.
    mirror.clear();
    detach();
    leaveFullscreen();
    options.onTokenSpent?.();
    touch();
  }

  function endSuperseded(): void {
    settle();
    status = 'superseded';
    warning = null;
    // The mirror stays: it may hold changes the server never saw, and a resume in this browser merges it.
    detach();
    leaveFullscreen();
    options.onTokenSpent?.();
    touch();
  }

  function endFailed(reason: FailureState): void {
    settle();
    status = 'failed';
    failure = reason;
    detach();
    leaveFullscreen();
    touch();
  }

  function beginSubmit(trigger: 'candidate' | 'time_expired'): void {
    if (status !== 'active' || !started || !isPrimary()) return;
    settle();
    status = 'submitting';
    submitTrigger = trigger;
    unconfirmedExpiry = trigger === 'time_expired' ? deadlineAt : null;
    submitNotBefore = 0;
    counting = false;
    warning = null;
    timeWarning = null;
    // A submit does not wait for a retry delay.
    retryAt = adapter.now();
    touch();
    if (!inFlight) pump();
  }

  // ───────────────────────────── proctor callbacks ─────────────────────────────

  function onProctorEvent(event: ProctorEventInput, info: ProctorEmitInfo): void {
    if (!isLive()) return;
    const existing = queue.find((entry) => entry.event.id === event.id);
    if (existing) {
      existing.event = event;
      existing.rev = ++rev;
    } else {
      // A record that is not the first of its event: the first one was acknowledged and left the queue.
      queue.push({ event, rev: ++rev, stored: !info.isNew, sends: 0 });
      if (queue.length > LIMITS.maxEventsPerAttempt) queue.shift();
    }
    persist();
    if (status === 'active') {
      if (info.final && info.severity === 'violation') {
        const count = serverViolations + unstoredViolations();
        warning = {
          id: event.id,
          type: event.type,
          durationMs: event.durationMs ?? null,
          count,
          limit: maxViolations,
          title: warningTitle(count, maxViolations),
          message: violationText(event.type, event.durationMs ?? null),
          consequence: warningConsequence(count, maxViolations),
        };
      } else if (info.isNew && info.severity !== 'violation') {
        const message = noticeText(event.type, event.meta);
        if (message) notice = { id: event.id, type: event.type, message };
      }
    }
    // The server may end the attempt on a violation, so it hears about it at once.
    requestSync(adapter.now() + (info.severity === 'info' ? EXAM.typingDebounceMs : 0));
    touch();
  }

  function visitCurrent(): void {
    if (currentId === null || !isEditable()) return;
    const answer = answers.get(currentId)!;
    if (answer.visited) return;
    answer.visited = true;
    answer.seq += 1;
    refreshAnswerState(currentId);
    typingDueAt = adapter.now() + EXAM.typingDebounceMs;
  }

  function onProctorState(next: ProctorState): void {
    const previous = proctorState;
    proctorState = next;
    if (started && isLive() && next.role === 'primary' && previous.role !== 'primary') {
      if (previous.role === 'secondary') {
        // The tab that ran the attempt is gone. Pick up what it left in the mirror, then what it saved.
        const data = mirror.load();
        if (data) mergeMirror(data);
        for (const id of order) refreshAnswerState(id);
        needsRefresh = true;
      }
      visitCurrent();
      persist();
      reschedule();
    }
    settle();
    touch();
  }

  // ───────────────────────────── actions ─────────────────────────────

  function questionOf(id: number): ExamQuestion {
    const question = questionById.get(id);
    if (!question) throw new Error(`Question ${id} is not part of this test`);
    return question;
  }

  function readOnly(): ChangeResult {
    return {
      ok: false,
      reason: 'read_only',
      message:
        status === 'active'
          ? 'Answers cannot be changed in this tab right now.'
          : 'The test has ended, so answers can no longer be changed.',
    };
  }

  function change(id: number, urgent: boolean, mutate: (answer: Answer) => void): ChangeResult {
    const answer = answers.get(id)!;
    mutate(answer);
    answer.seq += 1;
    refreshAnswerState(id);
    persist();
    const now = adapter.now();
    if (urgent) requestSync(now);
    else {
      typingDueAt = now + EXAM.typingDebounceMs;
      reschedule();
    }
    touch();
    return OK;
  }

  function setResponse(id: number, response: AnswerResponse | null): ChangeResult {
    const question = questionOf(id);
    if (!isEditable()) return readOnly();
    let next = response;
    if (next !== null) {
      const problem = responseProblem(question, next);
      if (problem === 'type') throw new Error(`The response does not fit question ${id} (${question.type})`);
      if (problem === 'too_long') {
        return {
          ok: false,
          reason: 'too_long',
          message:
            question.type === 'coding'
              ? `Your code is larger than ${LIMITS.codeMaxBytes / 1024} KB. Shorten it: the last change was not saved.`
              : `Your answer is longer than ${LIMITS.subjectiveMaxChars.toLocaleString('en')} characters. Shorten it: the last change was not saved.`,
        };
      }
      if (next.type === 'mcq' && question.type === 'mcq') {
        // Display order, so that the same selection always has the same value.
        const selected = new Set(next.selectedOptionIds);
        next = {
          type: 'mcq',
          selectedOptionIds: question.options
            .map((option) => option.id)
            .filter((optionId) => selected.has(optionId)),
        };
      }
    }
    if (sameResponse(answers.get(id)!.response, next)) return OK;
    // A choice is one deliberate click; text arrives keystroke by keystroke.
    const urgent = question.type === 'mcq' || next === null;
    return change(id, urgent, (answer) => {
      answer.response = next;
      answer.visited = true;
    });
  }

  function selectOption(id: number, optionId: string, selected?: boolean): ChangeResult {
    const question = questionOf(id);
    if (question.type !== 'mcq') throw new Error(`Question ${id} is not a multiple-choice question`);
    if (!question.options.some((option) => option.id === optionId)) {
      throw new Error(`Option ${optionId} is not part of question ${id}`);
    }
    const current = answers.get(id)!.response;
    const chosen = new Set(current?.type === 'mcq' ? current.selectedOptionIds : []);
    const turnOn = selected ?? (question.multiSelect ? !chosen.has(optionId) : true);
    if (!question.multiSelect && turnOn) chosen.clear();
    if (turnOn) chosen.add(optionId);
    else chosen.delete(optionId);
    return setResponse(id, { type: 'mcq', selectedOptionIds: [...chosen] });
  }

  function setFlagged(id: number, flagged: boolean): ChangeResult {
    questionOf(id);
    if (!isEditable()) return readOnly();
    if (answers.get(id)!.flagged === flagged) return OK;
    return change(id, true, (answer) => {
      answer.flagged = flagged;
    });
  }

  function goTo(id: number): void {
    questionOf(id);
    if (status !== 'active' || id === currentId) return;
    settle();
    currentId = id;
    visitCurrent();
    persist();
    reschedule();
    touch();
  }

  function step(offset: number): void {
    if (currentId === null) return;
    const target = order[(indexById.get(currentId) ?? 0) + offset];
    if (target !== undefined) goTo(target);
  }

  function onWake(): void {
    tick();
    // Timers of a hidden tab are throttled, so the heartbeat may be overdue.
    pump();
    touch();
  }

  function start(): void {
    if (started) return;
    started = true;
    if (!isLive()) return;
    const on = (target: 'window' | 'document', type: string, handler: (event: AdapterEvent) => void) =>
      unsubscribers.push(adapter.on(target, type, handler));
    on('document', 'visibilitychange', onWake);
    on('window', 'focus', onWake);
    on('window', 'pageshow', onWake);
    on('document', 'resume', onWake);
    on('window', 'online', () => {
      offlineSince = null;
      // The network is back: do not sit out the rest of a retry delay.
      if (failures > 0) retryAt = adapter.now();
      pump();
      touch();
    });
    on('window', 'offline', () => {
      offlineSince = adapter.now();
      touch();
    });
    on('window', 'pagehide', flushOnPageHide);
    if (options.confirmLeave !== false) {
      on('window', 'beforeunload', (event) => {
        if (!isLive()) return;
        event.preventDefault();
        event.returnValue = '';
      });
    }
    lastAccrual = adapter.now();
    // The first request goes out at once: it measures the clock offset and sends what a reload left behind.
    lastSentAt = -Infinity;
    failures = 0;
    tickTimer = adapter.setInterval(tick, tuning.tickMs);
    // Starts the detectors; with a second-tab check the role arrives a moment later (onProctorState).
    proctor.start();
    settle();
    tick();
    reschedule();
    touch();
  }

  function destroy(): void {
    if (!started) return;
    settle();
    persist();
    detach();
    started = false;
    touch();
  }

  // ───────────────────────────── start-up ─────────────────────────────

  if (status === 'submitted') {
    ended = {
      reason: exam.submitReason,
      submittedAt: null,
      answeredCount: null,
      questionCount: null,
      message: endedText(exam.submitReason, exam.maxViolations),
    };
    mirror.clear();
  } else {
    const data = mirror.load();
    if (data) mergeMirror(data);
  }
  for (const id of order) refreshAnswerState(id);

  return {
    exam,
    editorClipboard: proctor,
    start,
    destroy,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot,
    subscribeClock(listener) {
      clockListeners.add(listener);
      return () => clockListeners.delete(listener);
    },
    getClockSnapshot: () => clock,
    getRemainingMs,
    getTimeSpentMs(id) {
      questionOf(id);
      const running = counting && id === currentId ? adapter.now() - lastAccrual : 0;
      return Math.floor((time.get(id) ?? 0) + Math.min(Math.max(0, running), tuning.maxCountedGapMs));
    },
    goTo,
    next: () => step(1),
    previous: () => step(-1),
    setResponse,
    selectOption,
    clearResponse: (id) => setResponse(id, null),
    setFlagged,
    toggleFlagged: (id) => setFlagged(id, !answers.get(questionOf(id).id)!.flagged),
    submit: () => beginSubmit('candidate'),
    syncNow() {
      if (!canSync()) return;
      retryAt = adapter.now();
      dueAt = adapter.now();
      pump();
    },
    enterFullscreen: () => proctor.requestFullscreen(),
    dismissWarning() {
      if (!warning) return;
      warning = null;
      touch();
    },
    dismissNotice() {
      if (!notice) return;
      notice = null;
      touch();
    },
    dismissTimeWarning() {
      if (!timeWarning) return;
      timeWarning = null;
      touch();
    },
    suspendAwayDetection: (ms) => proctor.suspendAwayDetection(ms),
  };
}
