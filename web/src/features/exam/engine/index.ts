/**
 * The exam client engine: proctoring, answers, time, saving and recovery, without any UI framework.
 * README.md in this folder explains how the screens use it.
 *
 * The CodeMirror clipboard extension is not exported here, because importing it loads CodeMirror:
 *   import { proctorClipboard } from './engine/proctor/cm-clipboard';
 */
export { collectClientInfo, isStorageUsable, runSystemCheck } from './device';
export type { SystemCheckId, SystemCheckItem, SystemCheckResult } from './device';

export {
  clearAttemptToken,
  createApiTransport,
  discardPendingExam,
  loadAttemptToken,
  loadExam,
  openExamSession,
  requestFullscreen,
  saveAttemptToken,
  startExam,
} from './session/browser';
export type { ExamHandoff, OpenExamOptions } from './session/browser';

export { createExamSession, SESSION_TUNING } from './session/session';
export { mirrorKey } from './session/mirror';
export type {
  AnswerState,
  ChangeResult,
  ClockSnapshot,
  EndedState,
  ExamSession,
  ExamSessionOptions,
  ExamSnapshot,
  ExamTransport,
  FailureState,
  OverlayState,
  ProctorNotice,
  RequestOptions,
  SaveState,
  SessionStatus,
  StorageLike,
  SubmitState,
  TimeWarning,
  ViolationWarning,
} from './session/types';

export { createProctor, PROCTOR_INTERNALS } from './proctor/proctor';
export { createBrowserAdapter, SELF_MANAGED_ATTR } from './proctor/browser-adapter';
export { CLIPBOARD_MARKER_MIME, CLIPBOARD_NOTICE, InternalClipboard } from './proctor/clipboard';
export { BLOCKED_SHORTCUTS, comboOf } from './proctor/shortcuts';
export type {
  AdapterEvent,
  EditorClipboardSource,
  Proctor,
  ProctorAdapter,
  ProctorBlock,
  ProctorEmitInfo,
  ProctorOptions,
  ProctorState,
} from './proctor/types';

export {
  SUPERSEDED_TEXT,
  connectionText,
  endedText,
  humanDuration,
  noticeText,
  overlayText,
  submitRetryText,
  timeWarningText,
  violationText,
  warningConsequence,
  warningTitle,
} from './messages';
export type { OverlayText } from './messages';
