/**
 * Types of the proctor: the adapter boundary (everything the state machine needs from a browser), its options
 * and the state it publishes. The event taxonomy itself lives in shared/proctor.ts and is not repeated here.
 */
import type { ProctorEventType, Severity } from '../../../../../../shared/proctor';
import type { ProctorEventInput, ProctoringSettings } from '../../../../../../shared/types';
import type { InternalClipboard } from './clipboard';

// ───────────────────────────── adapter ─────────────────────────────

/** A DOM event as far as the state machine needs it. */
export interface AdapterEvent {
  type?: string;
  preventDefault(): void;
  stopPropagation(): void;
  defaultPrevented?: boolean;
  /** pageshow / pagehide: the page goes to or comes from the back/forward cache. */
  persisted?: boolean;
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  /** beforeunload: older Chromium shows the "Leave site?" dialog only when this is set. */
  returnValue?: unknown;
}

/** A text field (input, textarea, contenteditable) that a clipboard event targets. */
export interface EditableTarget {
  selectedText(): string;
  /** Replaces the current selection (an empty string deletes it), keeping native undo where possible. */
  replaceSelection(text: string): void;
}

/** What a paste or drop carries. */
export interface ClipboardPayload {
  text: string;
  /** Value of the internal marker format, when present. */
  marker: string | null;
  types: string[];
  files: number;
}

export interface ExclusiveHandle {
  release(): void;
}

export interface ProctorChannel {
  post(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
  close(): void;
}

export type EventTargetName = 'window' | 'document' | 'screen';

/**
 * The only door to the browser. `browser-adapter.ts` implements it with window / document / navigator /
 * screen; `testing/fake-adapter.ts` implements it with a virtual clock for unit tests. The exam session uses
 * the same object for its clocks, timers and page events.
 */
export interface ProctorAdapter {
  /** Monotonic milliseconds (performance.now()). */
  now(): number;
  /** The candidate's wall clock (Date.now()). Never used alone to decide how much time is left. */
  wallNow(): number;
  uuid(): string;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  /** Subscribes to a DOM event and returns the function that unsubscribes. */
  on(
    target: EventTargetName,
    type: string,
    handler: (event: AdapterEvent) => void,
    options?: { capture?: boolean },
  ): () => void;

  isHidden(): boolean;
  hasFocus(): boolean;
  /** Element fullscreen (document.fullscreenElement). */
  isFullscreen(): boolean;
  /** Browser-level fullscreen (F11): the window fills the screen but there is no fullscreen element. */
  isBrowserFullscreen(): boolean;
  /** Rejects unless called from a user gesture. */
  requestFullscreen(): Promise<void>;
  exitFullscreen(): Promise<void>;
  /** Keyboard Lock API (Chromium). Absent or a no-op elsewhere. */
  lockKeys?(codes: string[]): Promise<void>;
  unlockKeys?(): void;
  /** screen.isExtended; undefined when the browser does not have it (Firefox, Safari). */
  screenIsExtended(): boolean | undefined;
  isOnline(): boolean;
  isMac(): boolean;
  /** PerformanceNavigationTiming.type of this page load: navigate, reload, back_forward, prerender. */
  navigationType(): string | undefined;

  /** True when an editor integration (the CodeMirror extension) handles clipboard events at this target. */
  isSelfManaged(event: AdapterEvent): boolean;
  editable(event: AdapterEvent): EditableTarget | null;
  selectionText(): string;
  readTransfer(event: AdapterEvent): ClipboardPayload;
  writeMarker(event: AdapterEvent, marker: string, notice: string): void;

  /** Web Locks. `wait: false` resolves null at once when another tab holds the lock. Absent = single tab. */
  acquireExclusive?(name: string, wait: boolean): Promise<ExclusiveHandle | null>;
  openChannel?(name: string): ProctorChannel | null;
}

// ───────────────────────────── proctor ─────────────────────────────

export type MetaValue = string | number | boolean | null;

export interface ProctorEmitInfo {
  /** First record with this id. The server counts a violation once, when it first stores the event. */
  isNew: boolean;
  /** From shared/proctor.ts. The server assigns the stored severity itself. */
  severity: Severity;
  /** False only for the early record of an episode that is still in progress (durationMs is null). */
  final: boolean;
}

/** The blocking conditions, most important first. */
export type ProctorBlock = 'second_tab' | 'multiple_monitors' | 'fullscreen';

export interface ProctorOptions {
  /** The rules of the test (ExamPayload.test.proctoring). A rule that is off is neither watched nor enforced. */
  proctoring: ProctoringSettings;
  /** Names the Web Lock and the BroadcastChannel that detect a second tab. Use the attempt id. */
  attemptKey: string;
  /** True when this page load continues an attempt that was already running (recorded as page_reload). */
  resumed?: boolean;
  /**
   * 'escape' (default): while in fullscreen a short Esc press goes to the page (it closes the editor's search
   * panel) and the candidate has to hold Esc to leave fullscreen. Chromium only; ignored elsewhere.
   */
  keyboardLock?: 'escape' | 'off';
  /** The question on screen, stored with each event. */
  currentQuestionId?(): number | null;
  /**
   * Called for every record. An episode is delivered twice with the same id: when it is confirmed
   * (durationMs null) and when it ends (durationMs set, possibly a different type or more details).
   */
  onEvent(event: ProctorEventInput, info: ProctorEmitInfo): void;
  onStateChange?(state: ProctorState): void;
}

export interface ProctorState {
  running: boolean;
  /** 'secondary': another tab of this browser already runs this attempt, so this one must not show the test. */
  role: 'unknown' | 'primary' | 'secondary';
  /** A confirmed away episode is in progress. */
  away: boolean;
  awayKind: 'tab_switch' | 'focus_lost' | null;
  fullscreen: boolean;
  /** Fullscreen is required and the page is not in it. */
  needsFullscreen: boolean;
  /** Fullscreen was entered at least once on this page load (chooses between "enter" and "return to"). */
  everFullscreen: boolean;
  browserFullscreen: boolean;
  /** 'unsupported': this browser cannot tell. */
  multipleMonitors: boolean | 'unsupported';
  /** What has to hide the test right now, or null. */
  block: ProctorBlock | null;
}

/** What an editor integration (proctor/cm-clipboard) needs. `ExamSession.editorClipboard` provides it. */
export interface EditorClipboardSource {
  /** The in-memory clipboard shared with the plain text fields of the test. */
  readonly clipboard: InternalClipboard;
  /** Whether events of this type are produced under the test's rules (shared/proctor.ts isEventEnabled). */
  isEnabled(type: ProctorEventType): boolean;
  /** Records a blocked clipboard or drag action. Ignored when the rule is off. */
  report(type: ProctorEventType, meta?: Record<string, MetaValue>): void;
}

export interface Proctor extends EditorClipboardSource {
  start(): void;
  /** Ends open episodes (their duration is reported) and removes every listener and timer. */
  stop(): void;
  /** The same object until something changes. */
  getState(): ProctorState;
  /** Must be called from a user gesture (click or key handler). Resolves true when fullscreen was entered. */
  requestFullscreen(): Promise<boolean>;
  exitFullscreen(): Promise<void>;
  /** The app is about to open something that takes focus (a native file dialog): do not count it for `ms`. */
  suspendAwayDetection(ms: number): void;
  /** Closes what is open because the page is going away. Safe to call more than once. */
  handlePageHide(persisted: boolean): void;
}
