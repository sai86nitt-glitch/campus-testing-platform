import { describe, expect, it, vi } from 'vitest';
import { EXAM, LIMITS } from '../../../../../../shared/constants';
import { flushPromises } from '../testing/fake-adapter';
import { apiError, createSessionHarness, type SessionHarness } from '../testing/fakes';
import { SUPERSEDED_TEXT } from '../messages';
import { mirrorKey } from './mirror';
import { SESSION_TUNING } from './session';

const key = (h: SessionHarness) => mirrorKey(h.exam.attemptId);

/** Nothing listens, nothing is scheduled and nothing is sent, whatever happens next. */
function expectStopped(h: SessionHarness): void {
  const calls = h.transport.calls.length;
  expect(h.adapter.listenerCount()).toBe(0);
  expect(h.adapter.timerCount()).toBe(0);
  h.adapter.advance(5 * 60_000);
  h.session.syncNow();
  h.session.submit();
  h.adapter.emit('window', 'pagehide', { persisted: false });
  expect(h.transport.calls).toHaveLength(calls);
  expect(h.session.selectOption(1, 'a')).toMatchObject({ ok: false, reason: 'read_only' });
}

describe('submit', () => {
  it('sends the final answers with the submit request and ends once the server confirms', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'b');
    await h.run(100);
    h.session.setResponse(3, { type: 'subjective', text: 'final words' });
    h.session.submit();
    expect(h.snap()).toMatchObject({ status: 'submitting', editable: false });
    expect(h.snap().submit).toEqual({ state: 'sending', trigger: 'candidate', attempts: 1, error: null });
    expect(h.transport.last.kind).toBe('submit');
    expect(h.transport.last.body!.answers).toEqual([
      {
        questionId: 3,
        response: { type: 'subjective', text: 'final words' },
        flagged: false,
        visited: true,
        seq: 1,
      },
    ]);
    expect(h.storage!.getItem(key(h))).not.toBeNull();

    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().submit.state).toBe('confirmed');
    expect(h.snap().ended).toEqual({
      reason: 'candidate',
      submittedAt: h.server.submittedAt,
      answeredCount: 2,
      questionCount: 4,
      message: 'Your test has been submitted. You can close this window.',
    });
    expect(h.server.answers.get(3)!.response).toEqual({ type: 'subjective', text: 'final words' });
    // Confirmed: the backup has done its job and the token is of no further use.
    expect(h.storage!.getItem(key(h))).toBeNull();
    expect(h.tokenSpent.count).toBe(1);
    expectStopped(h);
  });

  it('submits once, however often it is asked to', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.submit();
    h.session.submit();
    h.adapter.advance(5_000);
    h.session.submit();
    expect(h.transport.calls.filter((call) => call.kind === 'submit')).toHaveLength(1);
    await h.transport.respond();
    h.session.submit();
    expect(h.transport.calls.filter((call) => call.kind === 'submit')).toHaveLength(1);
    expect(h.server.log.filter((entry) => entry.kind === 'submit')).toHaveLength(1);
  });

  it('waits for the request that is on its way before it submits', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    h.session.submit();
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['sync']);
    expect(h.snap().submit.state).toBe('sending');
    await h.transport.respond();
    h.adapter.advance(0);
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['submit']);
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.transport.maxInFlight).toBe(1);
  });

  it('retries until the server confirms and tells the candidate meanwhile', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'kept through the retries' });
    h.session.submit();
    await h.transport.fail();
    expect(h.snap().status).toBe('submitting');
    expect(h.snap().submit).toEqual({
      state: 'retrying',
      trigger: 'candidate',
      attempts: 1,
      error:
        'Your test could not be submitted yet because the server cannot be reached. Keep this page open: it is retried automatically and your answers are saved on this computer.',
    });
    h.adapter.advance(1_000);
    expect(h.snap().submit).toMatchObject({ state: 'sending', attempts: 2 });
    await h.transport.fail(apiError(503, 'internal_error', 'Restarting'));
    h.adapter.advance(2_000);
    expect(h.transport.last.kind).toBe('submit');
    expect(h.transport.last.body!.answers![0]).toMatchObject({ questionId: 3 });
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().submit).toEqual({ state: 'confirmed', trigger: 'candidate', attempts: 3, error: null });
    expect(h.server.answers.get(3)!.response).toEqual({
      type: 'subjective',
      text: 'kept through the retries',
    });
  });

  it('accepts "already submitted" when the first confirmation was lost on the way', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.submit();
    await h.transport.loseResponse();
    expect(h.server.status).toBe('submitted');
    expect(h.snap().status).toBe('submitting');
    await h.run(1_000);
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ reason: 'candidate', submittedAt: h.server.submittedAt });
    expect(h.tokenSpent.count).toBe(1);
  });

  it('treats 409 invalid_attempt_state as the end as well', async () => {
    const h = createSessionHarness();
    h.server.afterEnd = 'conflict';
    await h.startAndSync();
    h.session.submit();
    await h.transport.loseResponse();
    await h.run(1_000);
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toEqual({
      reason: null,
      submittedAt: null,
      answeredCount: null,
      questionCount: null,
      message:
        'This test has ended. Your answers up to that point have been saved. You can close this window.',
    });
    expect(h.storage!.getItem(key(h))).toBeNull();
  });

  it('sends what does not fit into one request first, then submits', async () => {
    const questions = Array.from({ length: 30 }, (_, index) => ({
      id: index + 1,
      type: 'subjective' as const,
      section: 'Writing',
      title: `Essay ${index + 1}`,
      body: 'Write.',
      marks: 5,
      maxWords: null,
    }));
    const h = createSessionHarness({ questions, storage: null });
    await h.startAndSync();
    // Four bytes per character: thirty of these are more than one request may carry.
    const text = '😀'.repeat(LIMITS.subjectiveMaxChars / 2);
    for (const question of questions) {
      expect(h.session.setResponse(question.id, { type: 'subjective', text }).ok).toBe(true);
    }
    h.session.submit();
    for (let i = 0; i < 10 && h.transport.pending.length > 0; i += 1) {
      await h.transport.respond();
      h.adapter.advance(0);
    }
    const kinds = h.transport.calls.slice(1).map((call) => call.kind);
    expect(kinds.length).toBeGreaterThanOrEqual(2);
    expect(kinds.at(-1)).toBe('submit');
    expect(kinds.slice(0, -1).every((kind) => kind === 'sync')).toBe(true);
    for (const call of h.transport.calls) {
      expect(new TextEncoder().encode(JSON.stringify(call.body)).length).toBeLessThanOrEqual(
        SESSION_TUNING.syncBodyBytes,
      );
    }
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ answeredCount: 30, questionCount: 30 });
  });

  it('leaves fullscreen when the test is over', async () => {
    const h = createSessionHarness({ proctoring: { requireFullscreen: true } });
    h.adapter.fullscreen = true;
    await h.startAndSync();
    expect(h.snap().overlay).toBeNull();
    h.session.submit();
    // No overlay and no violation for what the page does itself.
    await h.transport.respond();
    expect(h.adapter.fullscreen).toBe(false);
    expect(h.snap().overlay).toBeNull();
    expect(h.server.events.size).toBe(0);
  });

  it('opens as ended, without talking to the server, when the payload says the attempt is over', () => {
    const h = createSessionHarness({ status: 'submitted', submitReason: 'admin' });
    h.storage!.setItem(key(h), '{"left":"over"}');
    const again = createSessionHarness({ status: 'submitted', submitReason: 'admin', storage: h.storage });
    expect(again.snap()).toMatchObject({ status: 'submitted', editable: false });
    expect(again.snap().ended!.message).toBe(
      'Your test was submitted by the organisers. Your answers up to that point have been saved. You can close this window.',
    );
    expect(again.storage!.getItem(key(again))).toBeNull();
    again.session.start();
    expectStopped(again);
  });

  it('sends the submit at once, also while a failed sync is waiting for its retry', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    for (const delay of [1_000, 2_000, 4_000, 8_000]) {
      await h.transport.fail();
      h.adapter.advance(delay);
    }
    await h.transport.fail();
    // The next retry is sixteen seconds away.
    h.adapter.advance(1_000);
    expect(h.transport.pending).toHaveLength(0);
    h.session.submit();
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['submit']);
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
  });
});

describe('ended by the server', () => {
  it.each([
    ['admin', 'Your test was submitted by the organisers.'],
    ['time_expired', 'Time is up.'],
    ['candidate', 'Your test has been submitted.'],
  ] as const)('stops when a sync says the attempt was submitted (%s)', async (reason, text) => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'not sent in time' });
    h.server.end(reason);
    await h.run(EXAM.heartbeatMs);
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ reason, submittedAt: null, answeredCount: null });
    expect(h.snap().ended!.message).toContain(text);
    expect(h.snap().submit.state).toBe('confirmed');
    expect(h.storage!.getItem(key(h))).toBeNull();
    expect(h.tokenSpent.count).toBe(1);
    expectStopped(h);
  });

  it('stops when the violation limit is reached, and says why', async () => {
    const h = createSessionHarness({ proctoring: { detectTabSwitch: true, maxViolations: 2 } });
    await h.startAndSync();
    for (let i = 0; i < 2; i += 1) {
      h.adapter.switchTabAway();
      h.adapter.advance(1_000);
      h.adapter.switchTabBack();
      await h.run(500);
      if (i === 0) {
        expect(h.snap().status).toBe('active');
        expect(h.snap().violations).toEqual({ count: 1, limit: 2 });
      }
    }
    expect(h.server.submitReason).toBe('violation_limit');
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ reason: 'violation_limit' });
    expect(h.snap().ended!.message).toBe(
      'Your test was submitted automatically because the limit of 2 violations was reached. Your answers up to that point have been saved. You can close this window.',
    );
    // The warning dialog of the last violation does not sit on top of the end screen.
    expect(h.snap().warning).toBeNull();
    expectStopped(h);
  });

  it('leaves no backup behind when the attempt ends while the candidate is away', async () => {
    const h = createSessionHarness({ proctoring: { detectTabSwitch: true } });
    await h.startAndSync();
    h.adapter.switchTabAway();
    await h.run(5_000);
    expect(h.storage!.getItem(key(h))).not.toBeNull();
    h.server.end('admin');
    await h.run(EXAM.heartbeatMs);
    expect(h.snap().status).toBe('submitted');
    // Stopping the proctor closes the open episode; that last record must not bring the backup back.
    expect(h.storage!.getItem(key(h))).toBeNull();
    h.adapter.switchTabBack();
    expect(h.storage!.getItem(key(h))).toBeNull();
    expectStopped(h);
  });

  it('accepts the server ending the attempt while a submit is being retried', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.submit();
    await h.transport.fail();
    h.server.end('time_expired');
    await h.run(1_000);
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ reason: 'time_expired' });
  });
});

describe('session_superseded', () => {
  it('stops syncing, keeps the local backup and tells the screens', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'only on this computer' });
    h.adapter.advance(EXAM.typingDebounceMs);
    await h.transport.fail(
      apiError(401, 'session_superseded', 'This test was opened in another window or device.'),
    );
    expect(h.snap()).toMatchObject({
      status: 'superseded',
      editable: false,
      supersededMessage: SUPERSEDED_TEXT,
    });
    expect(h.snap().ended).toBeNull();
    expect(h.snap().failure).toBeNull();
    expect(h.snap().connection).toBe('online');
    // The server never saw this answer. A resume in this browser picks it up from here.
    expect(h.storage!.json<{ answers: Record<number, unknown> }>(key(h))!.answers[3]).toMatchObject({
      response: { type: 'subjective', text: 'only on this computer' },
    });
    expect(h.tokenSpent.count).toBe(1);
    expectStopped(h);
    expect(h.snap().status).toBe('superseded');
  });

  it('does not retry a submit that was superseded', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.submit();
    await h.transport.fail(apiError(401, 'session_superseded', 'Opened elsewhere.'));
    expect(h.snap().status).toBe('superseded');
    expect(h.snap().submit.state).toBe('idle');
    expectStopped(h);
  });

  it('leaves fullscreen so that the candidate can get to the other window', async () => {
    const h = createSessionHarness({ proctoring: { requireFullscreen: true } });
    h.adapter.fullscreen = true;
    await h.startAndSync();
    h.adapter.advance(EXAM.heartbeatMs);
    await h.transport.fail(apiError(401, 'session_superseded', 'Opened elsewhere.'));
    expect(h.adapter.fullscreen).toBe(false);
    expect(h.snap().overlay).toBeNull();
  });
});

describe('a request the server refuses for good', () => {
  it.each([
    [400, 'validation_error', 'answers.0.response: Question 1 accepts only one selected option'],
    [401, 'unauthenticated', 'This request did not carry a test session. Open your personal test link.'],
    [403, 'forbidden', 'Not allowed.'],
    [404, 'not_found', 'Not found.'],
    [413, 'payload_too_large', 'The request is too large.'],
  ])('stops on %i %s and surfaces the message of the server', async (status, code, message) => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    await h.transport.fail(apiError(status, code, message));
    expect(h.snap()).toMatchObject({ status: 'failed', editable: false, failure: { code, message } });
    expect(h.snap().ended).toBeNull();
    // Nothing was confirmed, so nothing is thrown away.
    expect(h.storage!.getItem(key(h))).not.toBeNull();
    expect(h.tokenSpent.count).toBe(0);
    expectStopped(h);
  });

  it.each([
    [500, 'internal_error'],
    [502, 'internal_error'],
    [503, 'internal_error'],
    [429, 'rate_limited'],
    [408, 'request_timeout'],
    [0, 'network_error'],
    [200, 'unexpected_response'],
  ])('keeps trying on %i %s', async (status, code) => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    await h.transport.fail(apiError(status, code, 'Try again'));
    expect(h.snap().status).toBe('active');
    await h.run(1_000);
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
  });

  it('keeps trying when the transport throws something that is not an API error', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    await h.transport.fail(new TypeError('Failed to fetch'));
    expect(h.snap()).toMatchObject({ status: 'active', connection: 'reconnecting' });
    await h.run(1_000);
    expect(h.snap().connection).toBe('online');
  });
});

describe('the last flush when the page goes away', () => {
  it('sends what is still unsent with keepalive, without waiting for a debounce', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    await h.run(3_000);
    h.session.setResponse(3, { type: 'subjective', text: 'typed just before closing the tab' });
    h.adapter.emit('window', 'pagehide', { persisted: false });
    expect(h.transport.calls).toHaveLength(2);
    expect(h.transport.last.kind).toBe('sync');
    expect(h.transport.last.options).toEqual({ keepalive: true });
    expect(h.transport.last.body).toMatchObject({
      currentQuestionId: 1,
      answers: [{ questionId: 3, response: { text: 'typed just before closing the tab' }, seq: 1 }],
      timeSpentMs: { 1: 3_000 },
    });
  });

  it('does not wait for a request that is in flight', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    h.session.selectOption(2, 'q');
    h.adapter.emit('window', 'pagehide', { persisted: false });
    expect(h.transport.pending).toHaveLength(2);
    expect(h.transport.last.options?.keepalive).toBe(true);
    expect(h.transport.last.body!.answers!.map((answer) => answer.questionId)).toEqual([1, 2]);
  });

  it('keeps the body under the keepalive limit of browsers; what does not fit stays in the backup', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    const code = 'y = 2  # a long solution\n'.repeat(2_600);
    expect(code.length).toBeGreaterThan(SESSION_TUNING.keepaliveBodyBytes);
    h.session.setResponse(4, { type: 'coding', code });
    h.session.setResponse(3, { type: 'subjective', text: 'small enough' });
    h.adapter.emit('window', 'pagehide', { persisted: false });
    const body = h.transport.last.body!;
    expect(JSON.stringify(body).length).toBeLessThanOrEqual(SESSION_TUNING.keepaliveBodyBytes);
    expect(SESSION_TUNING.keepaliveBodyBytes).toBeLessThan(64 * 1024);
    expect(body.answers!.map((answer) => answer.questionId)).toEqual([3]);
    const mirror = h.storage!.json<{ answers: Record<number, { response: { code: string } }> }>(key(h))!;
    expect(mirror.answers[4]!.response.code).toBe(code);
  });

  it('closes an episode that is still open, so that its duration is not lost', async () => {
    const h = createSessionHarness({ proctoring: { detectTabSwitch: true } });
    await h.startAndSync();
    h.adapter.blur();
    h.adapter.advance(5_000);
    await h.transport.drain();
    expect([...h.server.events.values()][0]).toMatchObject({ type: 'focus_lost', durationMs: null });
    h.adapter.advance(2_000);
    h.adapter.emit('window', 'pagehide', { persisted: false });
    expect(h.transport.last.options?.keepalive).toBe(true);
    expect(h.transport.last.body!.events).toEqual([
      expect.objectContaining({ type: 'focus_lost', durationMs: 7_000, meta: { endedBy: 'pagehide' } }),
    ]);
  });

  it('takes the acknowledgement when the page survives after all', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'kept' });
    // Into the back/forward cache and out again.
    h.adapter.emit('window', 'pagehide', { persisted: true });
    await h.transport.respond();
    expect(h.snap().answers[3]!.saved).toBe(true);
    expect(h.snap().status).toBe('active');
    h.adapter.emit('window', 'pageshow', { persisted: true });
    await h.run(EXAM.heartbeatMs);
    expect(h.transport.last.body!.answers).toBeUndefined();
  });

  it('survives a transport that throws during the flush', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    const sync = vi.spyOn(h.transport, 'sync').mockImplementationOnce(() => {
      throw new TypeError('keepalive body too large');
    });
    h.session.setResponse(3, { type: 'subjective', text: 'kept locally' });
    expect(() => h.adapter.emit('window', 'pagehide', { persisted: false })).not.toThrow();
    expect(sync).toHaveBeenCalledTimes(1);
    await flushPromises();
    expect(h.storage!.getItem(key(h))).toContain('kept locally');
  });
});

describe('leaving the page', () => {
  it('asks "Leave site?" while the test is running and no longer once it has ended', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    const during = h.adapter.emit('window', 'beforeunload');
    expect(during.defaultPrevented).toBe(true);
    expect(during.returnValue).toBe('');
    h.session.submit();
    await h.transport.respond();
    const after = h.adapter.emit('window', 'beforeunload');
    expect(after.defaultPrevented).toBe(false);
  });

  it('does not ask when the screens switch the question off', async () => {
    const h = createSessionHarness({ session: { confirmLeave: false } });
    await h.startAndSync();
    expect(h.adapter.emit('window', 'beforeunload').defaultPrevented).toBe(false);
  });
});

describe('start and destroy', () => {
  it('detaches everything on destroy without ending the attempt', async () => {
    const h = createSessionHarness({ proctoring: { detectTabSwitch: true, blockCopyPaste: true } });
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'unsent' });
    expect(h.adapter.listenerCount()).toBeGreaterThan(0);
    h.session.destroy();
    expect(h.adapter.listenerCount()).toBe(0);
    expect(h.adapter.timerCount()).toBe(0);
    expect(h.snap()).toMatchObject({ status: 'active', editable: false });
    expect(h.server.status).toBe('in_progress');
    expect(h.storage!.getItem(key(h))).toContain('unsent');
    h.adapter.advance(60_000);
    expect(h.transport.calls).toHaveLength(1);
  });

  it('can be started again and then sends at once (React StrictMode mounts twice)', async () => {
    const h = createSessionHarness();
    h.session.start();
    h.session.destroy();
    h.session.start();
    h.adapter.advance(0);
    expect(h.transport.calls).toHaveLength(1);
    expect(h.transport.last.body!.answers).toEqual([
      expect.objectContaining({ questionId: 1, visited: true }),
    ]);
    await h.transport.respond();
    h.session.selectOption(1, 'a');
    await h.run(100);
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
    expect(h.session.getTimeSpentMs(1)).toBe(100);
  });

  it('ignores the answer to a request that was cut off by destroy and sends the change again', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    const cut = h.transport.last;
    h.session.destroy();
    expect(cut.options?.signal?.aborted).toBe(true);
    expect(cut.aborted).toBe(true);
    await flushPromises();
    expect(h.snap().connection).toBe('online');
    h.session.start();
    h.adapter.advance(0);
    // Not at the next heartbeat: at once.
    expect(h.transport.calls).toHaveLength(3);
    expect(h.transport.last).not.toBe(cut);
    expect(h.transport.last.body!.answers![0]).toMatchObject({ questionId: 1, seq: 2 });
  });
});
