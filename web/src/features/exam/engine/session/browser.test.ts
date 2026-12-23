import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SubmitResponse, SyncResponse } from '../../../../../../shared/types';
import { isApiError } from '../../../../lib/api';
import { apiFailure, mockApi } from '../../../../test/mockApi';
import { makeExam } from '../testing/fakes';
import {
  clearAttemptToken,
  createApiTransport,
  discardPendingExam,
  loadAttemptToken,
  loadExam,
  openExamSession,
  requestFullscreen,
  saveAttemptToken,
  startExam,
} from './browser';
import { mirrorKey } from './mirror';

const INVITE = 'invite-token-abc';
const TOKEN = 'attempt-token-0123456789';

const exam = () => makeExam(Date.now());

function syncResponse(overrides: Partial<SyncResponse> = {}): SyncResponse {
  const payload = exam();
  return {
    status: 'in_progress',
    submitReason: null,
    serverNow: Date.now(),
    deadlineAt: payload.deadlineAt,
    remainingMs: payload.remainingMs,
    violationCount: 0,
    maxViolations: 0,
    ackedSeqs: {},
    ackedEventIds: [],
    ...overrides,
  };
}

/** Every place a page could leak the token to: storage that outlives the tab, and the address bar. */
function expectTokenOnlyInSessionStorage(token: string): void {
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)!;
    expect(key).not.toContain(token);
    expect(localStorage.getItem(key)).not.toContain(token);
  }
  expect(window.location.href).not.toContain(token);
  expect(document.cookie).not.toContain(token);
}

afterEach(() => {
  discardPendingExam();
});

describe('the attempt token', () => {
  it('is kept in sessionStorage under the invite token, and nowhere else', () => {
    saveAttemptToken(INVITE, TOKEN);
    expect(loadAttemptToken(INVITE)).toBe(TOKEN);
    expect(loadAttemptToken('another-invite')).toBeNull();
    expect(sessionStorage.length).toBe(1);
    expect(localStorage.length).toBe(0);
    expectTokenOnlyInSessionStorage(TOKEN);
    clearAttemptToken(INVITE);
    expect(loadAttemptToken(INVITE)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('does without sessionStorage when the browser blocks it', () => {
    const blocked = {
      get sessionStorage(): Storage {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    } as unknown as Window;
    expect(() => saveAttemptToken(INVITE, TOKEN, blocked)).not.toThrow();
    expect(loadAttemptToken(INVITE, blocked)).toBeNull();
    expect(() => clearAttemptToken(INVITE, blocked)).not.toThrow();
  });
});

describe('startExam and loadExam', () => {
  it('starts the attempt with the client info of this browser and hands the result to the exam page once', async () => {
    const payload = exam();
    const server = mockApi({
      'POST /api/candidate/:inviteToken/start': { attemptToken: TOKEN, exam: payload },
    });
    const handoff = await startExam(INVITE);
    const call = server.calls('POST /api/candidate/:inviteToken/start')[0]!;
    expect(call.params).toEqual({ inviteToken: INVITE });
    expect(call.body).toEqual({
      clientInfo: expect.objectContaining({
        userAgent: navigator.userAgent,
        viewportWidth: window.innerWidth,
        isExtended: null,
        touchPoints: 0,
      }),
    });
    expect(handoff).toEqual({
      attemptToken: TOKEN,
      exam: payload,
      resumed: false,
      receivedAt: { mono: expect.any(Number), wall: expect.any(Number) },
    });
    expect(loadAttemptToken(INVITE)).toBe(TOKEN);
    expectTokenOnlyInSessionStorage(TOKEN);

    // The exam page picks it up without another request...
    await expect(loadExam(INVITE)).resolves.toBe(handoff);
    expect(server.calls()).toHaveLength(1);
    // ...and only once: a later call is a reload.
    server.set('GET /api/attempt', { exam: payload });
    const reloaded = await loadExam(INVITE);
    expect(reloaded).toMatchObject({ attemptToken: TOKEN, resumed: true });
    expect(reloaded).not.toBe(handoff);
  });

  it('marks a resumed attempt as resumed', async () => {
    const payload = { ...exam(), startedAt: Date.now() - 10 * 60_000 };
    mockApi({ 'POST /api/candidate/:inviteToken/start': { attemptToken: TOKEN, exam: payload } });
    await expect(startExam(INVITE)).resolves.toMatchObject({ resumed: true });
  });

  it('does not hand the result of one invite link to another', async () => {
    const server = mockApi({
      'POST /api/candidate/:inviteToken/start': { attemptToken: TOKEN, exam: exam() },
    });
    await startExam(INVITE);
    await expect(loadExam('someone-elses-invite')).resolves.toBeNull();
    expect(server.calls()).toHaveLength(1);
  });

  it('rejects with the error of the server and stores nothing when the start is refused', async () => {
    mockApi({
      'POST /api/candidate/:inviteToken/start': apiFailure(
        'requirements_not_met',
        'This test must be taken on a laptop or desktop computer.',
        {
          failures: [{ id: 'desktop', message: 'This test must be taken on a laptop or desktop computer.' }],
        },
      ),
    });
    const error: unknown = await startExam(INVITE).catch((reason: unknown) => reason);
    expect(isApiError(error, 'requirements_not_met')).toBe(true);
    expect(sessionStorage.length).toBe(0);
    await expect(loadExam(INVITE)).resolves.toBeNull();
  });

  it('continues after a reload with the stored token, without rotating it', async () => {
    const payload = exam();
    saveAttemptToken(INVITE, TOKEN);
    const server = mockApi({ 'GET /api/attempt': { exam: payload } });
    const handoff = await loadExam(INVITE);
    expect(handoff).toEqual({
      attemptToken: TOKEN,
      exam: payload,
      resumed: true,
      receivedAt: { mono: expect.any(Number), wall: expect.any(Number) },
    });
    expect(server.calls('GET /api/attempt')[0]!.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(server.calls()).toHaveLength(1);
    expect(loadAttemptToken(INVITE)).toBe(TOKEN);
  });

  it('answers null without a request when this tab has no token', async () => {
    const server = mockApi({ 'GET /api/attempt': { exam: exam() } });
    await expect(loadExam(INVITE)).resolves.toBeNull();
    expect(server.calls()).toHaveLength(0);
  });

  it.each(['session_superseded', 'unauthenticated'] as const)(
    'answers null and forgets the token when the server no longer accepts it (%s)',
    async (code) => {
      saveAttemptToken(INVITE, TOKEN);
      mockApi({ 'GET /api/attempt': apiFailure(code, 'Open your personal link again.') });
      await expect(loadExam(INVITE)).resolves.toBeNull();
      expect(loadAttemptToken(INVITE)).toBeNull();
    },
  );

  it('rejects, and keeps the token, when the server cannot be reached', async () => {
    saveAttemptToken(INVITE, TOKEN);
    mockApi({ 'GET /api/attempt': apiFailure('internal_error', 'Something went wrong.') });
    const error: unknown = await loadExam(INVITE).catch((reason: unknown) => reason);
    expect(isApiError(error, 'internal_error')).toBe(true);
    expect(loadAttemptToken(INVITE)).toBe(TOKEN);
  });
});

describe('createApiTransport', () => {
  it('sends the token as a Bearer header, never in the URL, and passes keepalive on', async () => {
    const response = syncResponse();
    const server = mockApi({ 'POST /api/attempt/sync': response });
    const transport = createApiTransport(TOKEN);
    const body = { clientNow: Date.now(), currentQuestionId: 1 };
    await expect(transport.sync(body, { keepalive: true })).resolves.toEqual(response);
    const call = server.calls('POST /api/attempt/sync')[0]!;
    expect(call.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call.body).toEqual(body);
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(String(url)).toBe('/api/attempt/sync');
    expect(init).toMatchObject({ method: 'POST', keepalive: true });

    await transport.sync(body);
    expect(vi.mocked(fetch).mock.calls[1]![1]!.keepalive).toBeFalsy();
  });

  it('submits and reloads the attempt through the declared routes', async () => {
    const payload = exam();
    const submitted: SubmitResponse = {
      ...syncResponse({ status: 'submitted', submitReason: 'candidate' }),
      status: 'submitted',
      submittedAt: Date.now(),
      answeredCount: 3,
      questionCount: 4,
    };
    const server = mockApi({ 'POST /api/attempt/submit': submitted, 'GET /api/attempt': { exam: payload } });
    const transport = createApiTransport(TOKEN);
    await expect(transport.submit({ clientNow: 1 })).resolves.toEqual(submitted);
    await expect(transport.fetchExam()).resolves.toEqual(payload);
    expect(server.calls().map((call) => call.headers.get('Authorization'))).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
    ]);
  });

  it('rejects with an ApiError that carries the code of the server', async () => {
    mockApi({ 'POST /api/attempt/sync': apiFailure('session_superseded', 'Opened in another window.') });
    const error: unknown = await createApiTransport(TOKEN)
      .sync({ clientNow: 1 })
      .catch((reason: unknown) => reason);
    expect(isApiError(error, 'session_superseded')).toBe(true);
  });

  it('gives up a request when its signal is aborted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
          }),
      ),
    );
    const controller = new AbortController();
    const pending = createApiTransport(TOKEN).sync({ clientNow: 1 }, { signal: controller.signal });
    controller.abort(new DOMException('The request took too long', 'TimeoutError'));
    const error: unknown = await pending.catch((reason: unknown) => reason);
    // Reported like a dropped connection, so the session retries it.
    expect(isApiError(error, 'network_error')).toBe(true);
  });
});

describe('openExamSession', () => {
  it('runs a session in the real window: first sync, submit, token and backup cleared', async () => {
    const payload = exam();
    const submitted: SubmitResponse = {
      ...syncResponse({ status: 'submitted', submitReason: 'candidate' }),
      status: 'submitted',
      submittedAt: Date.now(),
      answeredCount: 1,
      questionCount: 4,
    };
    const server = mockApi({
      'POST /api/candidate/:inviteToken/start': { attemptToken: TOKEN, exam: payload },
      'POST /api/attempt/sync': ({ body }) => {
        const answers = (body as { answers?: Array<{ questionId: number; seq: number }> }).answers ?? [];
        return syncResponse({
          ackedSeqs: Object.fromEntries(answers.map((answer) => [answer.questionId, answer.seq])),
        });
      },
      'POST /api/attempt/submit': submitted,
    });
    const handoff = await startExam(INVITE);
    const session = openExamSession(handoff, INVITE, { confirmLeave: false });
    expect(session.getSnapshot()).toMatchObject({ status: 'active', localBackup: true });
    session.start();
    await vi.waitFor(() => expect(server.calls('POST /api/attempt/sync')).toHaveLength(1));
    await vi.waitFor(() => expect(session.getSnapshot().save.state).toBe('saved'));

    expect(session.selectOption(1, 'b')).toEqual({ ok: true });
    expect(localStorage.getItem(mirrorKey(payload.attemptId))).toContain('"selectedOptionIds":["b"]');
    expectTokenOnlyInSessionStorage(TOKEN);

    session.submit();
    await vi.waitFor(() => expect(session.getSnapshot().status).toBe('submitted'));
    const submit = server.calls('POST /api/attempt/submit')[0]!;
    expect(submit.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(submit.body).toMatchObject({
      answers: [{ questionId: 1, response: { selectedOptionIds: ['b'] } }],
    });
    expect(session.getSnapshot().ended).toMatchObject({ reason: 'candidate', answeredCount: 1 });
    // Confirmed end: neither the token nor the backup is left on this computer.
    expect(loadAttemptToken(INVITE)).toBeNull();
    expect(localStorage.getItem(mirrorKey(payload.attemptId))).toBeNull();
    session.destroy();
  });

  it('forgets the token when the session is superseded', async () => {
    mockApi({
      'POST /api/candidate/:inviteToken/start': { attemptToken: TOKEN, exam: exam() },
      'POST /api/attempt/sync': apiFailure('session_superseded', 'Opened in another window.'),
    });
    const session = openExamSession(await startExam(INVITE), INVITE, { confirmLeave: false });
    session.start();
    await vi.waitFor(() => expect(session.getSnapshot().status).toBe('superseded'));
    expect(loadAttemptToken(INVITE)).toBeNull();
    session.destroy();
  });
});

describe('requestFullscreen', () => {
  function windowWith(request: (() => Promise<void>) | undefined, enters = true): Window {
    const doc = { fullscreenElement: null as unknown, documentElement: {} as Record<string, unknown> };
    if (request) {
      doc.documentElement.requestFullscreen = async () => {
        await request();
        if (enters) doc.fullscreenElement = doc.documentElement;
      };
    }
    return { document: doc } as unknown as Window;
  }

  it('resolves true once the page is in fullscreen', async () => {
    const request = vi.fn(() => Promise.resolve());
    await expect(requestFullscreen(windowWith(request))).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('resolves false when the browser refuses (no user gesture, a policy) or has no fullscreen', async () => {
    const refused = () => Promise.reject(new TypeError('Permissions check failed'));
    await expect(requestFullscreen(windowWith(refused))).resolves.toBe(false);
    await expect(requestFullscreen(windowWith(undefined))).resolves.toBe(false);
    await expect(requestFullscreen(windowWith(() => Promise.resolve(), false))).resolves.toBe(false);
    // jsdom has no fullscreen at all.
    await expect(requestFullscreen()).resolves.toBe(false);
  });
});
