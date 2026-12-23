/** The public types of the exam session: what it needs, the snapshot the screens render, and its actions. */
import type { SubmitReason } from '../../../../../../shared/constants';
import type { ProctorEventType } from '../../../../../../shared/proctor';
import type {
  AnswerResponse,
  ExamPayload,
  SubmitResponse,
  SyncRequest,
  SyncResponse,
} from '../../../../../../shared/types';
import type { EditorClipboardSource, ProctorAdapter, ProctorBlock } from '../proctor/types';

// ───────────────────────────── environment ─────────────────────────────

export interface RequestOptions {
  signal?: AbortSignal;
  /** Lets the request outlive the page (the last flush on pagehide). The body must stay under 64 KiB. */
  keepalive?: boolean;
}

/** The three calls of the attempt API. Failures reject with an ApiError (web/src/lib/api.ts). */
export interface ExamTransport {
  sync(body: SyncRequest, options?: RequestOptions): Promise<SyncResponse>;
  submit(body: SyncRequest, options?: RequestOptions): Promise<SubmitResponse>;
  fetchExam(options?: RequestOptions): Promise<ExamPayload>;
}

/** The part of Storage the engine uses. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export interface ExamSessionOptions {
  /** From POST /api/candidate/:inviteToken/start, or from GET /api/attempt after a reload. */
  exam: ExamPayload;
  transport: ExamTransport;
  adapter: ProctorAdapter;
  /** localStorage, for the mirror of unsaved work. Null when the browser does not allow it. */
  storage: StorageLike | null;
  /**
   * The attempt was already running before this page load (recorded as page_reload). Default: true when the
   * payload shows that the attempt started earlier than the response that carried it.
   */
  resumed?: boolean;
  /** The adapter's clocks at the moment the payload arrived, for the first estimate of the server clock. */
  receivedAt?: { mono: number; wall: number };
  /** Source of jitter for retry delays. Default Math.random. */
  random?(): number;
  /** Ask "Leave site?" when the tab is closed or reloaded while the test is running. Default true. */
  confirmLeave?: boolean;
  /** See ProctorOptions.keyboardLock. */
  keyboardLock?: 'escape' | 'off';
  /** Called once when the attempt token is of no further use (confirmed end, or superseded). */
  onTokenSpent?(): void;
}

// ───────────────────────────── snapshot ─────────────────────────────

/**
 * - active: the test is running.
 * - submitting: the candidate (or the clock) submitted; waiting for the server to confirm. Answers are locked.
 *   When the clock started it and the server answers that the time was extended, the status returns to active.
 * - submitted: the server confirmed the end, for whatever reason (`ended` says which).
 * - superseded: the test was opened in another window or on another device. Nothing is sent any more.
 * - failed: the server refused a request for good (`failure` holds its message). Nothing is sent any more.
 */
export type SessionStatus = 'active' | 'submitting' | 'submitted' | 'superseded' | 'failed';

export interface AnswerState {
  questionId: number;
  response: AnswerResponse | null;
  flagged: boolean;
  visited: boolean;
  /** shared/scoring isAnswered: a non-blank response (untouched starter code does not count). */
  answered: boolean;
  /** The server has stored exactly this state. */
  saved: boolean;
}

export interface SaveState {
  /**
   * saved: everything is on the server. unsaved: a change waits for its debounce. saving: a request is on
   * its way. retrying: the last request failed and is retried.
   */
  state: 'saved' | 'unsaved' | 'saving' | 'retrying';
  /** Candidate's clock (epoch ms) at the last request the server answered. Null before the first. */
  lastSavedAt: number | null;
  /** Questions whose latest state the server has not confirmed. */
  unsavedCount: number;
}

export interface OverlayState {
  kind: ProctorBlock;
  title: string;
  message: string;
  /** Label for the button that must call enterFullscreen() from its click handler; null = no button. */
  actionLabel: string | null;
}

/** Shown as a modal after a violation episode has ended. */
export interface ViolationWarning {
  /** The id of the event; a new id means a new warning. */
  id: string;
  type: ProctorEventType;
  durationMs: number | null;
  /** Violations so far, this one included. */
  count: number;
  /** 0 = the test only records violations. */
  limit: number;
  title: string;
  message: string;
  /** What further violations lead to; null when the test only records them. */
  consequence: string | null;
}

/** Shown as a short toast: a blocked paste, a blocked shortcut. */
export interface ProctorNotice {
  id: string;
  type: ProctorEventType;
  message: string;
}

export interface TimeWarning {
  /** One of EXAM.warnAtMs. */
  thresholdMs: number;
  message: string;
}

export interface SubmitState {
  /** idle → sending → (retrying → sending)* → confirmed. */
  state: 'idle' | 'sending' | 'retrying' | 'confirmed';
  /** Who started it: the candidate, or the clock reaching zero. */
  trigger: 'candidate' | 'time_expired' | null;
  /** Submit requests sent so far. */
  attempts: number;
  /** Why the last attempt failed, in words for the candidate. */
  error: string | null;
}

export interface EndedState {
  /** Null when the server ended the attempt without saying why. */
  reason: SubmitReason | null;
  /** Server time. Null when unknown. */
  submittedAt: number | null;
  answeredCount: number | null;
  questionCount: number | null;
  message: string;
}

export interface FailureState {
  /** An error code of shared/api.ts. */
  code: string;
  /** The server's message. */
  message: string;
}

export interface ExamSnapshot {
  status: SessionStatus;
  /** False while answers must not change: not active, or this tab is the blocked second tab. */
  editable: boolean;
  /** Keyed by question id; every question has an entry. An entry keeps its identity until it changes. */
  answers: Readonly<Record<number, AnswerState>>;
  /** Null only for a test without questions. */
  currentQuestionId: number | null;
  /** Position of the current question in exam.questions; -1 without questions. */
  currentIndex: number;
  counts: { total: number; answered: number; flagged: number; visited: number };
  save: SaveState;
  /**
   * online: the last request was answered. reconnecting: it failed and is being retried. offline: the
   * browser itself reports no network.
   */
  connection: 'online' | 'reconnecting' | 'offline';
  /** Text for the connection banner; null while online. */
  connectionMessage: string | null;
  /** False when localStorage cannot be written: unsaved work then lives in this tab only. */
  localBackup: boolean;
  /** Server time of the deadline. It moves when an admin extends the time. */
  deadlineAt: number;
  timeWarning: TimeWarning | null;
  violations: { count: number; limit: number };
  /** The test has to be hidden behind this. */
  overlay: OverlayState | null;
  warning: ViolationWarning | null;
  notice: ProctorNotice | null;
  submit: SubmitState;
  /** Set when status is 'submitted'. */
  ended: EndedState | null;
  /** Set when status is 'failed'. */
  failure: FailureState | null;
  /** Set when status is 'superseded'. */
  supersededMessage: string | null;
}

/** Changes every second; kept apart from the main snapshot so that only the countdown re-renders. */
export interface ClockSnapshot {
  /** Whole seconds left, rounded up like shared/format formatClock. */
  remainingSeconds: number;
  remainingMs: number;
  /** The countdown reached zero. The test is submitted as soon as the server's clock agrees. */
  expired: boolean;
}

// ───────────────────────────── actions ─────────────────────────────

export type ChangeResult =
  | { ok: true }
  | {
      ok: false;
      /** read_only: the test is not editable right now. too_long: the answer exceeds the server's limit. */
      reason: 'read_only' | 'too_long';
      message: string;
    };

export interface ExamSession {
  /** The payload the session was created from (questions, candidate, test title, rules). */
  readonly exam: ExamPayload;
  /** For proctorClipboard() of proctor/cm-clipboard. */
  readonly editorClipboard: EditorClipboardSource;

  /** Attaches listeners and timers, starts proctoring and the first sync. Call once the exam screen is shown. */
  start(): void;
  /** Detaches everything without ending the attempt (unmount). start() may be called again. */
  destroy(): void;

  subscribe(listener: () => void): () => void;
  getSnapshot(): ExamSnapshot;
  subscribeClock(listener: () => void): () => void;
  getClockSnapshot(): ClockSnapshot;
  /** Milliseconds left by the server's clock, computed now. */
  getRemainingMs(): number;
  /** Time spent on a question so far, including the part not yet sent. */
  getTimeSpentMs(questionId: number): number;

  goTo(questionId: number): void;
  next(): void;
  previous(): void;

  /** Sets or clears (null) the response of a question. MCQ changes are sent at once, text after a pause. */
  setResponse(questionId: number, response: AnswerResponse | null): ChangeResult;
  /** MCQ convenience: single choice selects, multiple choice toggles; `selected` forces the state. */
  selectOption(questionId: number, optionId: string, selected?: boolean): ChangeResult;
  clearResponse(questionId: number): ChangeResult;
  setFlagged(questionId: number, flagged: boolean): ChangeResult;
  toggleFlagged(questionId: number): ChangeResult;

  /** Sends the final answers and submits. Retried until the server confirms; see snapshot.submit. */
  submit(): void;
  /** Sends now instead of waiting for the next retry or heartbeat (a "Retry now" button). */
  syncNow(): void;

  /** MUST be called from a click or key handler. Resolves true when fullscreen was entered. */
  enterFullscreen(): Promise<boolean>;
  dismissWarning(): void;
  dismissNotice(): void;
  dismissTimeWarning(): void;
  /** The app is about to open something that takes focus, such as a file dialog: do not count it for `ms`. */
  suspendAwayDetection(ms: number): void;
}
