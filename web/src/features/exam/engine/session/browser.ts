/**
 * The browser side of the session: the transport over the typed API client, the attempt token in
 * sessionStorage, and the hand-over from the candidate's home page (which calls "start") to the exam page.
 *
 * The attempt token is a Bearer credential that rotates on every start or resume. It lives in memory and in
 * sessionStorage (so that a reload of the exam page can continue without rotating it again) and nowhere else:
 * not in localStorage, not in a URL.
 */
import type { ExamPayload } from '../../../../../../shared/types';
import { api, isApiError } from '../../../../lib/api';
import { collectClientInfo } from '../device';
import { createBrowserAdapter } from '../proctor/browser-adapter';
import { createExamSession } from './session';
import type { ExamSession, ExamSessionOptions, ExamTransport, StorageLike } from './types';

const TOKEN_PREFIX = 'ctp:attempt-token:';

export function createApiTransport(attemptToken: string): ExamTransport {
  return {
    sync: (body, options) =>
      api('POST /api/attempt/sync', {
        token: attemptToken,
        body,
        signal: options?.signal,
        keepalive: options?.keepalive,
      }),
    submit: (body, options) =>
      api('POST /api/attempt/submit', { token: attemptToken, body, signal: options?.signal }),
    fetchExam: async (options) =>
      (await api('GET /api/attempt', { token: attemptToken, signal: options?.signal })).exam,
  };
}

/** Reading the property itself throws when the browser blocks storage for the site. */
function storageOf(win: Window, kind: 'localStorage' | 'sessionStorage'): StorageLike | null {
  try {
    return win[kind] ?? null;
  } catch {
    return null;
  }
}

export function saveAttemptToken(inviteToken: string, attemptToken: string, win: Window = window): void {
  try {
    storageOf(win, 'sessionStorage')?.setItem(TOKEN_PREFIX + inviteToken, attemptToken);
  } catch {
    // Without sessionStorage a reload needs "Resume" on the candidate's home page, which issues a new token.
  }
}

export function loadAttemptToken(inviteToken: string, win: Window = window): string | null {
  try {
    return storageOf(win, 'sessionStorage')?.getItem(TOKEN_PREFIX + inviteToken) || null;
  } catch {
    return null;
  }
}

export function clearAttemptToken(inviteToken: string, win: Window = window): void {
  try {
    storageOf(win, 'sessionStorage')?.removeItem(TOKEN_PREFIX + inviteToken);
  } catch {
    // Nothing to clear.
  }
}

/** What the exam page needs to open a session. */
export interface ExamHandoff {
  attemptToken: string;
  exam: ExamPayload;
  /** The attempt was already running before this page load. */
  resumed: boolean;
  /** The clocks at the moment the payload arrived (see ExamSessionOptions.receivedAt). */
  receivedAt: { mono: number; wall: number };
}

/** The response of a start that the exam page has not picked up yet. Memory only. */
let pending: { inviteToken: string; handoff: ExamHandoff } | null = null;

const clocks = (win: Window) => ({ mono: win.performance.now(), wall: Date.now() });

/**
 * Starts or resumes the attempt: POST /api/candidate/:inviteToken/start with this browser's ClientInfo. The
 * token is stored for reloads and the result is kept for loadExam(), so the caller can simply navigate to the
 * exam page afterwards. Rejects with the API's ApiError (requirements_not_met, test_not_available...).
 *
 * When the test requires fullscreen, call requestFullscreen() first, in the same click handler: after the
 * request has returned, the click no longer counts as a user gesture.
 */
export async function startExam(inviteToken: string, win: Window = window): Promise<ExamHandoff> {
  const response = await api('POST /api/candidate/:inviteToken/start', {
    params: { inviteToken },
    body: { clientInfo: collectClientInfo(win) },
  });
  const { exam } = response;
  const handoff: ExamHandoff = {
    attemptToken: response.attemptToken,
    exam,
    // The server says which it was. One that does not (an older build) started a new attempt at the server
    // time of this very response.
    resumed: response.resumed ?? exam.serverNow - exam.startedAt > 1_000,
    receivedAt: clocks(win),
  };
  saveAttemptToken(inviteToken, handoff.attemptToken, win);
  pending = { inviteToken, handoff };
  return handoff;
}

/**
 * For the exam page: the attempt to show, or null when this tab holds no usable token (the candidate then
 * has to go back to the home page and press Start or Resume).
 *
 * Right after startExam() it returns that result. After a reload it asks the server with the stored token
 * (GET /api/attempt), which does not rotate the token. Other failures (network, server) reject.
 */
export async function loadExam(inviteToken: string, win: Window = window): Promise<ExamHandoff | null> {
  if (pending && pending.inviteToken === inviteToken) {
    const { handoff } = pending;
    pending = null;
    return handoff;
  }
  const attemptToken = loadAttemptToken(inviteToken, win);
  if (!attemptToken) return null;
  try {
    const { exam } = await api('GET /api/attempt', { token: attemptToken });
    return { attemptToken, exam, resumed: true, receivedAt: clocks(win) };
  } catch (error) {
    // Replaced by a newer session, or the attempt is gone: the token is of no use any more.
    if (isApiError(error) && error.status === 401) {
      clearAttemptToken(inviteToken, win);
      return null;
    }
    throw error;
  }
}

/** Forgets a start() result that was never picked up. For tests and for leaving the flow early. */
export function discardPendingExam(): void {
  pending = null;
}

export type OpenExamOptions = Pick<ExamSessionOptions, 'confirmLeave' | 'keyboardLock'>;

/** Creates the session of a hand-over with the real browser environment. Call start() on it afterwards. */
export function openExamSession(
  handoff: ExamHandoff,
  inviteToken: string,
  options: OpenExamOptions = {},
  win: Window = window,
): ExamSession {
  return createExamSession({
    exam: handoff.exam,
    transport: createApiTransport(handoff.attemptToken),
    adapter: createBrowserAdapter(win),
    storage: storageOf(win, 'localStorage'),
    resumed: handoff.resumed,
    receivedAt: handoff.receivedAt,
    onTokenSpent: () => clearAttemptToken(inviteToken, win),
    ...options,
  });
}

/**
 * Fullscreen for the Start button, before a session exists. MUST be called from the click handler itself.
 * Resolves false when the browser refuses.
 */
export async function requestFullscreen(win: Window = window): Promise<boolean> {
  try {
    await win.document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    return win.document.fullscreenElement != null;
  } catch {
    return false;
  }
}
