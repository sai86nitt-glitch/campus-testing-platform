import { describe, expect, it, vi } from 'vitest';
import { EXAM, LIMITS } from '../../../../../../shared/constants';
import type { ExamQuestion } from '../../../../../../shared/types';
import { flushPromises } from '../testing/fake-adapter';
import { createSessionHarness } from '../testing/fakes';
import { SESSION_TUNING } from './session';

const MINUTE = 60_000;

describe('answers and change tracking', () => {
  it('starts with every question, the first one current, and nothing sent before start()', () => {
    const h = createSessionHarness();
    const snapshot = h.snap();
    expect(snapshot.status).toBe('active');
    expect(Object.keys(snapshot.answers).map(Number)).toEqual([1, 2, 3, 4]);
    expect(snapshot.currentQuestionId).toBe(1);
    expect(snapshot.currentIndex).toBe(0);
    expect(snapshot.counts).toEqual({ total: 4, answered: 0, flagged: 0, visited: 0 });
    expect(snapshot.editable).toBe(false);
    h.adapter.advance(5 * MINUTE);
    expect(h.transport.calls).toHaveLength(0);
    expect(h.adapter.listenerCount()).toBe(0);
  });

  it('marks the first question as visited on start and sends it with the first sync', async () => {
    const h = createSessionHarness();
    h.session.start();
    expect(h.snap().editable).toBe(true);
    expect(h.snap().answers[1]).toMatchObject({ visited: true, saved: false });
    h.adapter.advance(0);
    expect(h.transport.calls).toHaveLength(1);
    expect(h.transport.last.kind).toBe('sync');
    expect(h.transport.last.body).toEqual({
      clientNow: h.adapter.wall,
      currentQuestionId: 1,
      answers: [{ questionId: 1, response: null, flagged: false, visited: true, seq: 1 }],
    });
    expect(h.snap().save.state).toBe('saving');
    await h.transport.respond();
    expect(h.snap().answers[1]!.saved).toBe(true);
    expect(h.snap().save).toEqual({ state: 'saved', lastSavedAt: h.adapter.wall, unsavedCount: 0 });
  });

  it('raises the seq on every change and sends only what changed since the last acknowledgement', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'b');
    h.session.selectOption(1, 'c');
    h.session.setFlagged(2, true);
    expect(h.snap().save).toMatchObject({ state: 'unsaved', unsavedCount: 2 });
    h.adapter.advance(0);
    expect(h.transport.last.body!.answers).toEqual([
      {
        questionId: 1,
        response: { type: 'mcq', selectedOptionIds: ['c'] },
        flagged: false,
        visited: true,
        seq: 3,
      },
      { questionId: 2, response: null, flagged: true, visited: false, seq: 1 },
    ]);
    await h.transport.respond();
    expect(h.snap().save.unsavedCount).toBe(0);

    // Nothing changed: the heartbeat carries no answers at all.
    h.adapter.advance(EXAM.heartbeatMs);
    expect(h.transport.calls).toHaveLength(3);
    expect(h.transport.last.body!.answers).toBeUndefined();
    await h.transport.respond();

    h.session.toggleFlagged(2);
    h.adapter.advance(0);
    expect(h.transport.last.body!.answers).toEqual([
      { questionId: 2, response: null, flagged: false, visited: false, seq: 2 },
    ]);
  });

  it('does not count a change made during a request as saved by that request', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'first' });
    h.adapter.advance(EXAM.typingDebounceMs);
    expect(h.transport.pending).toHaveLength(1);
    h.session.setResponse(3, { type: 'subjective', text: 'first and second' });
    h.adapter.advance(10_000);
    // Still the one request: the newer text waits for its answer.
    expect(h.transport.pending).toHaveLength(1);
    await h.transport.respond();
    expect(h.snap().answers[3]).toMatchObject({ saved: false, response: { text: 'first and second' } });
    expect(h.server.answers.get(3)!.response).toEqual({ type: 'subjective', text: 'first' });

    h.adapter.advance(0);
    expect(h.transport.last.body!.answers).toEqual([
      {
        questionId: 3,
        response: { type: 'subjective', text: 'first and second' },
        flagged: false,
        visited: true,
        seq: 2,
      },
    ]);
    await h.transport.respond();
    expect(h.snap().answers[3]!.saved).toBe(true);
    expect(h.server.answers.get(3)!.response).toEqual({ type: 'subjective', text: 'first and second' });
  });

  it('moves above a higher seq the server already holds and sends the answer again', async () => {
    const h = createSessionHarness({
      answers: { 1: { seq: 5, visited: true, response: { type: 'mcq', selectedOptionIds: ['a'] } } },
    });
    // Written by an earlier page of this attempt whose mirror was lost.
    h.server.answers.set(1, {
      questionId: 1,
      response: { type: 'mcq', selectedOptionIds: ['a'] },
      flagged: false,
      visited: true,
      seq: 9,
    });
    await h.startAndSync();
    h.session.selectOption(1, 'b');
    h.adapter.advance(0);
    expect(h.transport.last.body!.answers![0]).toMatchObject({ questionId: 1, seq: 6 });
    await h.transport.respond();
    // The server kept its seq 9, so the write was ignored.
    expect(h.snap().answers[1]!.saved).toBe(false);
    h.adapter.advance(0);
    expect(h.transport.last.body!.answers![0]).toMatchObject({ questionId: 1, seq: 10 });
    await h.transport.respond();
    expect(h.snap().answers[1]!.saved).toBe(true);
    expect(h.server.answers.get(1)).toMatchObject({ seq: 10, response: { selectedOptionIds: ['b'] } });
  });

  it('selects one option for single choice and toggles options, in display order, for multiple choice', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.session.selectOption(1, 'c');
    expect(h.snap().answers[1]!.response).toEqual({ type: 'mcq', selectedOptionIds: ['c'] });
    h.session.selectOption(1, 'c', false);
    expect(h.snap().answers[1]!.response).toEqual({ type: 'mcq', selectedOptionIds: [] });
    expect(h.snap().answers[1]!.answered).toBe(false);

    h.session.selectOption(2, 'r');
    h.session.selectOption(2, 'p');
    expect(h.snap().answers[2]!.response).toEqual({ type: 'mcq', selectedOptionIds: ['p', 'r'] });
    h.session.selectOption(2, 'r');
    expect(h.snap().answers[2]!.response).toEqual({ type: 'mcq', selectedOptionIds: ['p'] });
    expect(h.snap().counts.answered).toBe(1);
  });

  it('does not raise the seq when a change changes nothing', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    await h.run(100);
    const calls = h.transport.calls.length;
    const before = h.snap();
    expect(h.session.selectOption(1, 'a')).toEqual({ ok: true });
    expect(h.session.setFlagged(1, false)).toEqual({ ok: true });
    expect(h.session.clearResponse(3)).toEqual({ ok: true });
    expect(h.snap()).toBe(before);
    h.adapter.advance(1_000);
    expect(h.transport.calls).toHaveLength(calls);
  });

  it('counts untouched starter code as unanswered and cleared answers as unanswered', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    const starter = (h.exam.questions[3] as Extract<ExamQuestion, { type: 'coding' }>).starterCode;
    h.session.setResponse(4, { type: 'coding', code: starter });
    expect(h.snap().answers[4]!.answered).toBe(false);
    h.session.setResponse(4, { type: 'coding', code: `${starter}# done\n` });
    expect(h.snap().answers[4]!.answered).toBe(true);
    h.session.setResponse(3, { type: 'subjective', text: 'An answer' });
    expect(h.snap().counts.answered).toBe(2);
    h.session.clearResponse(3);
    expect(h.snap().answers[3]).toMatchObject({ response: null, answered: false });
    expect(h.snap().counts.answered).toBe(1);
  });

  it('refuses an answer the server would reject for its length, with a message, and keeps the old one', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'short' });
    const tooLong = h.session.setResponse(3, {
      type: 'subjective',
      text: 'x'.repeat(LIMITS.subjectiveMaxChars + 1),
    });
    expect(tooLong).toMatchObject({ ok: false, reason: 'too_long' });
    expect(tooLong.ok ? '' : tooLong.message).toContain('20,000 characters');
    expect(h.snap().answers[3]!.response).toEqual({ type: 'subjective', text: 'short' });
    expect(
      h.session.setResponse(3, { type: 'subjective', text: 'x'.repeat(LIMITS.subjectiveMaxChars) }).ok,
    ).toBe(true);

    // The limit for code is in bytes: these characters take two bytes each.
    const wide = 'é'.repeat(LIMITS.codeMaxBytes / 2 + 1);
    expect(wide.length).toBeLessThan(LIMITS.codeMaxBytes);
    expect(h.session.setResponse(4, { type: 'coding', code: wide })).toMatchObject({
      ok: false,
      reason: 'too_long',
    });
    expect(h.snap().answers[4]!.response).toBeNull();
  });

  it('throws on a programming error: unknown question, unknown option, a response of the wrong type', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    expect(() => h.session.setResponse(99, null)).toThrow('Question 99 is not part of this test');
    expect(() => h.session.goTo(99)).toThrow('Question 99');
    expect(() => h.session.selectOption(1, 'zz')).toThrow('Option zz');
    expect(() => h.session.selectOption(3, 'a')).toThrow('not a multiple-choice question');
    expect(() => h.session.setResponse(1, { type: 'subjective', text: 'no' })).toThrow(
      'does not fit question 1',
    );
    // Two options for a single-choice question would fail the whole sync on the server.
    expect(() => h.session.setResponse(1, { type: 'mcq', selectedOptionIds: ['a', 'b'] })).toThrow(
      'does not fit',
    );
    expect(h.snap().answers[1]!.response).toBeNull();
  });

  it('keeps the snapshot and the untouched answers identical until something changes', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    const listener = vi.fn();
    const unsubscribe = h.session.subscribe(listener);
    const before = h.snap();
    expect(h.snap()).toBe(before);
    // Ticks alone change nothing the screens render from this snapshot.
    h.adapter.advance(3_000);
    expect(h.snap()).toBe(before);
    expect(listener).not.toHaveBeenCalled();

    h.session.selectOption(2, 'q');
    expect(listener).toHaveBeenCalled();
    const after = h.snap();
    expect(after).not.toBe(before);
    expect(after.answers[1]).toBe(before.answers[1]);
    expect(after.answers[2]).not.toBe(before.answers[2]);
    expect(after.violations).toBe(before.violations);
    expect(after.submit).toBe(before.submit);
    expect(after.counts).toEqual({ total: 4, answered: 1, flagged: 0, visited: 2 });

    unsubscribe();
    listener.mockClear();
    h.session.selectOption(2, 'p');
    expect(listener).not.toHaveBeenCalled();
  });

  it('is read-only before start() and once the test is being submitted', async () => {
    const h = createSessionHarness();
    expect(h.session.selectOption(1, 'a')).toMatchObject({ ok: false, reason: 'read_only' });
    await h.startAndSync();
    h.session.submit();
    const result = h.session.setResponse(3, { type: 'subjective', text: 'too late' });
    expect(result).toEqual({
      ok: false,
      reason: 'read_only',
      message: 'The test has ended, so answers can no longer be changed.',
    });
    expect(h.session.setFlagged(1, true)).toMatchObject({ ok: false, reason: 'read_only' });
    expect(h.snap().answers[3]!.response).toBeNull();
    expect(h.snap().editable).toBe(false);
  });
});

describe('navigation', () => {
  it('moves with goTo, next and previous, stops at both ends and marks questions as visited', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.previous();
    expect(h.snap().currentQuestionId).toBe(1);
    h.session.next();
    expect(h.snap()).toMatchObject({ currentQuestionId: 2, currentIndex: 1 });
    expect(h.snap().answers[2]!.visited).toBe(true);
    h.session.goTo(4);
    h.session.next();
    expect(h.snap()).toMatchObject({ currentQuestionId: 4, currentIndex: 3 });
    h.session.previous();
    expect(h.snap().currentQuestionId).toBe(3);
    expect(h.snap().counts.visited).toBe(4);
  });

  it('reports the current question and the visits with the next sync, after a short pause', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.goTo(2);
    h.session.goTo(4);
    h.adapter.advance(EXAM.typingDebounceMs - 1);
    expect(h.transport.calls).toHaveLength(1);
    h.adapter.advance(1);
    expect(h.transport.last.body).toMatchObject({
      currentQuestionId: 4,
      answers: [
        { questionId: 2, visited: true, seq: 1 },
        { questionId: 4, visited: true, seq: 1 },
      ],
    });
    await h.transport.respond();
    expect(h.server.answers.get(4)).toMatchObject({ visited: true });
  });
});

describe('time per question', () => {
  it('counts for the question on screen and for no other', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    await h.run(10_000);
    h.session.goTo(3);
    await h.run(4_000);
    expect(h.session.getTimeSpentMs(1)).toBe(10_000);
    expect(h.session.getTimeSpentMs(3)).toBe(4_000);
    expect(h.session.getTimeSpentMs(2)).toBe(0);
    // Between two ticks the running part is included.
    h.adapter.advance(300);
    expect(h.session.getTimeSpentMs(3)).toBe(4_300);
  });

  it('does not count while the page is hidden', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    await h.run(2_000);
    h.adapter.hide();
    await h.run(30_000);
    expect(h.session.getTimeSpentMs(1)).toBe(2_000);
    h.adapter.show();
    await h.run(1_000);
    expect(h.session.getTimeSpentMs(1)).toBe(3_000);
  });

  it('does not count while a blocking overlay covers the test', async () => {
    const h = createSessionHarness({ proctoring: { requireFullscreen: true } });
    await h.startAndSync();
    expect(h.snap().overlay?.kind).toBe('fullscreen');
    await h.run(5_000);
    expect(h.session.getTimeSpentMs(1)).toBe(0);

    expect(await h.session.enterFullscreen()).toBe(true);
    expect(h.snap().overlay).toBeNull();
    await h.run(3_000);
    expect(h.session.getTimeSpentMs(1)).toBe(3_000);

    h.adapter.setFullscreen(false);
    expect(h.snap().overlay?.kind).toBe('fullscreen');
    await h.run(4_000);
    expect(h.session.getTimeSpentMs(1)).toBe(3_000);
  });

  it('sends cumulative totals, and only for questions whose total grew', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.adapter.advance(EXAM.heartbeatMs);
    expect(h.transport.last.body!.timeSpentMs).toEqual({ 1: 15_000 });
    await h.transport.respond();
    expect(h.server.timeSpentMs.get(1)).toBe(15_000);

    h.session.goTo(3);
    h.adapter.advance(EXAM.typingDebounceMs);
    expect(h.transport.last.body!.timeSpentMs).toEqual({ 3: 1_500 });
    await h.transport.respond();

    h.session.goTo(1);
    h.adapter.advance(EXAM.heartbeatMs);
    // Totals, not differences: a request that arrives twice cannot count twice.
    expect(h.transport.last.body!.timeSpentMs).toEqual({ 1: 30_000 });
  });

  it('continues from the totals the server already has after a resume', async () => {
    const h = createSessionHarness({ answers: { 1: { seq: 1, visited: true, timeSpentMs: 30_000 } } });
    expect(h.session.getTimeSpentMs(1)).toBe(30_000);
    await h.startAndSync();
    // Nothing new yet, so the first sync did not repeat the total.
    expect(h.transport.calls[0]!.body!.timeSpentMs).toBeUndefined();
    h.adapter.advance(EXAM.heartbeatMs);
    expect(h.transport.last.body!.timeSpentMs).toEqual({ 1: 45_000 });
  });

  it('does not count the time a computer was asleep', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    await h.run(2_000);
    // No timer ran for ten minutes, then the page wakes up.
    h.adapter.jump(10 * MINUTE);
    h.adapter.advance(0);
    await flushPromises();
    expect(h.session.getTimeSpentMs(1)).toBeLessThanOrEqual(2_000 + SESSION_TUNING.maxCountedGapMs);
  });

  it('stops counting once the test is submitted', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    await h.run(3_000);
    h.session.submit();
    h.adapter.advance(5_000);
    expect(h.session.getTimeSpentMs(1)).toBe(3_000);
    expect(h.transport.last.kind).toBe('submit');
    expect(h.transport.last.body!.timeSpentMs).toEqual({ 1: 3_000 });
  });
});

describe('clock', () => {
  it('computes the remaining time from the server deadline, whatever the candidate clock says', () => {
    // The candidate's computer is ten minutes slow.
    const h = createSessionHarness({ serverOffsetMs: 10 * MINUTE, minutesLeft: 60 });
    expect(h.exam.deadlineAt - h.adapter.wall).toBe(70 * MINUTE);
    expect(h.session.getRemainingMs()).toBe(60 * MINUTE);
    expect(h.session.getClockSnapshot()).toEqual({
      remainingSeconds: 3_600,
      remainingMs: 60 * MINUTE,
      expired: false,
    });
  });

  it('uses the clocks of the moment the payload arrived, not of the moment the session was created', () => {
    const adapterTime = createSessionHarness().adapter;
    const receivedAt = { mono: adapterTime.mono, wall: adapterTime.wall };
    adapterTime.advance(8_000);
    // The candidate read the instructions for eight seconds between the start response and the exam screen.
    const h = createSessionHarness({
      adapter: adapterTime,
      minutesLeft: 60,
      serverNow: receivedAt.wall,
      deadlineAt: receivedAt.wall + 60 * MINUTE,
      session: { receivedAt },
    });
    expect(h.session.getRemainingMs()).toBe(60 * MINUTE - 8_000);
  });

  it('counts down once a second and notifies only the clock subscribers', async () => {
    const h = createSessionHarness({ minutesLeft: 60 });
    await h.startAndSync();
    const onClock = vi.fn();
    const onSnapshot = vi.fn();
    h.session.subscribeClock(onClock);
    h.session.subscribe(onSnapshot);
    h.adapter.advance(3_000);
    expect(onClock).toHaveBeenCalledTimes(3);
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(h.session.getClockSnapshot().remainingSeconds).toBe(3_597);
    const clock = h.session.getClockSnapshot();
    h.adapter.advance(400);
    // Stable between two seconds.
    expect(h.session.getClockSnapshot()).toBe(clock);
  });

  it('places the server time of a response in the middle of the round trip', async () => {
    const h = createSessionHarness({ minutesLeft: 60 });
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    h.adapter.advance(4_000);
    await h.transport.respond();
    expect(h.session.getRemainingMs()).toBe(h.server.deadlineAt - h.server.now() - 2_000);
  });

  it('measures the clock offset again with every response', async () => {
    const h = createSessionHarness({ minutesLeft: 60 });
    await h.startAndSync();
    // The first estimate was 3 s off (a slow start request).
    h.server.offsetMs += 3_000;
    await h.run(EXAM.heartbeatMs);
    expect(h.session.getRemainingMs()).toBe(60 * MINUTE - EXAM.heartbeatMs - 3_000);
  });

  it('follows a deadline the server moved', async () => {
    const h = createSessionHarness({ minutesLeft: 30 });
    await h.startAndSync();
    h.server.deadlineAt += 10 * MINUTE;
    await h.run(EXAM.heartbeatMs);
    expect(h.snap().deadlineAt).toBe(h.exam.deadlineAt + 10 * MINUTE);
    expect(h.session.getRemainingMs()).toBe(40 * MINUTE - EXAM.heartbeatMs);
    expect(h.session.getClockSnapshot().remainingSeconds).toBe(40 * 60 - 15);

    h.server.deadlineAt -= 35 * MINUTE;
    await h.run(EXAM.heartbeatMs);
    expect(h.session.getRemainingMs()).toBe(5 * MINUTE - 2 * EXAM.heartbeatMs);
  });

  it('shows a warning at five minutes and at one minute, each once', async () => {
    const h = createSessionHarness({ minutesLeft: 6 });
    await h.startAndSync();
    expect(h.snap().timeWarning).toBeNull();
    await h.run(MINUTE - 1_000);
    expect(h.snap().timeWarning).toBeNull();
    await h.run(1_000);
    expect(h.snap().timeWarning).toEqual({
      thresholdMs: 5 * MINUTE,
      message: '5 minutes left. Your test is submitted automatically when the time is up.',
    });
    h.session.dismissTimeWarning();
    expect(h.snap().timeWarning).toBeNull();
    await h.run(3 * MINUTE);
    expect(h.snap().timeWarning).toBeNull();
    await h.run(MINUTE);
    expect(h.snap().timeWarning).toEqual({
      thresholdMs: MINUTE,
      message: '1 minute left. Your test is submitted automatically when the time is up.',
    });
  });

  it('does not warn about a threshold that had passed before the page was opened', async () => {
    const h = createSessionHarness({ minutesLeft: 4 });
    await h.startAndSync();
    await h.run(10_000);
    expect(h.snap().timeWarning).toBeNull();
    await h.run(3 * MINUTE);
    expect(h.snap().timeWarning?.thresholdMs).toBe(MINUTE);
  });

  it('takes a warning back when the time is extended and warns again later', async () => {
    const h = createSessionHarness({ minutesLeft: 6 });
    await h.startAndSync();
    await h.run(MINUTE);
    expect(h.snap().timeWarning?.thresholdMs).toBe(5 * MINUTE);
    h.server.deadlineAt += 10 * MINUTE;
    await h.run(EXAM.heartbeatMs);
    expect(h.snap().timeWarning).toBeNull();
    await h.run(10 * MINUTE);
    expect(h.snap().timeWarning?.thresholdMs).toBe(5 * MINUTE);
  });

  it('submits by itself when the time is up: answers first, then the submit', async () => {
    const h = createSessionHarness({ minutesLeft: 1 });
    await h.startAndSync();
    await h.run(MINUTE - 1_000);
    h.session.setResponse(3, { type: 'subjective', text: 'typed in the last second' });
    expect(h.snap().status).toBe('active');
    h.adapter.advance(1_000);
    expect(h.snap()).toMatchObject({ status: 'submitting', editable: false });
    expect(h.snap().submit).toMatchObject({ state: 'sending', trigger: 'time_expired', attempts: 0 });
    expect(h.session.getClockSnapshot()).toEqual({ remainingSeconds: 0, remainingMs: 0, expired: true });
    // The last answers go first, and the answer tells whether the deadline still stands.
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['sync']);
    expect(h.transport.last.body!.answers).toEqual([
      expect.objectContaining({
        questionId: 3,
        response: { type: 'subjective', text: 'typed in the last second' },
      }),
    ]);
    await h.transport.respond();
    expect(h.snap().status).toBe('submitting');
    h.adapter.advance(0);
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['submit']);
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.server.answers.get(3)!.response).toEqual({
      type: 'subjective',
      text: 'typed in the last second',
    });
    // A submit that reaches the server at the deadline is recorded as "time ran out", for both sides.
    expect(h.snap().ended).toMatchObject({ reason: 'time_expired', answeredCount: 1, questionCount: 4 });
    expect(h.snap().ended!.message).toContain('Time is up');
  });

  it('does not submit at zero when the organisers extended the time in the last seconds', async () => {
    const h = createSessionHarness({ minutesLeft: 1 });
    await h.startAndSync();
    // Ten seconds before the end, after the last heartbeat this page will send in time.
    await h.run(50_000);
    h.server.deadlineAt += 5 * MINUTE;
    h.adapter.advance(10_000);
    expect(h.snap().status).toBe('submitting');
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['sync']);
    await h.transport.respond();
    expect(h.snap()).toMatchObject({ status: 'active', editable: true });
    expect(h.snap().submit).toEqual({ state: 'idle', trigger: null, attempts: 0, error: null });
    expect(h.session.getRemainingMs()).toBe(5 * MINUTE);
    expect(h.session.getClockSnapshot()).toMatchObject({ remainingSeconds: 300, expired: false });
    expect(h.server.status).toBe('in_progress');
    expect(h.transport.calls.some((call) => call.kind === 'submit')).toBe(false);

    // The candidate works on, and the new deadline ends the test as usual.
    expect(h.session.selectOption(1, 'a').ok).toBe(true);
    await h.run(5 * MINUTE + 1_000);
    expect(h.snap().status).toBe('submitted');
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
  });

  it('keeps trying at zero while the server cannot be reached, and accepts what it finally says', async () => {
    const h = createSessionHarness({ minutesLeft: 1 });
    await h.startAndSync();
    await h.run(MINUTE - 1_000);
    h.session.setResponse(3, { type: 'subjective', text: 'written just before the network dropped' });
    h.adapter.advance(1_000);
    expect(h.snap().status).toBe('submitting');
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
      await h.transport.fail();
      h.adapter.advance(delay);
    }
    expect(h.snap().submit).toMatchObject({
      trigger: 'time_expired',
      // Shown without flicker for as long as the retries go on.
      error: expect.stringContaining('could not be submitted yet'),
    });
    // By now the server has closed the attempt itself.
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ reason: 'time_expired' });
  });

  it('is correct after the computer slept, and asks the server instead of ending the test on its own', async () => {
    const h = createSessionHarness({ minutesLeft: 10 });
    await h.startAndSync();
    // Twenty minutes of sleep: the wall clock moved on, the page's monotonic clock did not.
    h.adapter.jump(0, 20 * MINUTE);
    h.adapter.advance(1_000);
    expect(h.session.getClockSnapshot().expired).toBe(true);
    expect(h.session.getRemainingMs()).toBe(0);
    // Not submitted on the word of the candidate's clock: the server is asked first.
    expect(h.snap().status).toBe('active');
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['sync']);
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ reason: 'time_expired' });
    expect(h.snap().ended!.message).toContain('Time is up');
  });

  it('shows the right time after a sleep that leaves time on the clock', async () => {
    const h = createSessionHarness({ minutesLeft: 30 });
    await h.startAndSync();
    h.adapter.jump(0, 20 * MINUTE);
    h.adapter.advance(1_000);
    // Shown at once, from the wall clock...
    expect(h.session.getClockSnapshot().remainingSeconds).toBe(10 * 60 - 1);
    // ...and confirmed by the server.
    expect(h.transport.pending).toHaveLength(1);
    await h.transport.respond();
    expect(h.snap().status).toBe('active');
    expect(h.session.getRemainingMs()).toBe(10 * MINUTE - 1_000);
  });

  it('submits when the page wakes up after the deadline and its own clock kept running', async () => {
    const h = createSessionHarness({ minutesLeft: 10 });
    await h.startAndSync();
    h.adapter.jump(20 * MINUTE);
    h.adapter.advance(0);
    expect(h.snap().status).toBe('submitting');
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
    expect(h.snap().ended).toMatchObject({ reason: 'time_expired' });
  });

  it('does not end the test when the candidate sets the computer clock ahead', async () => {
    const h = createSessionHarness({ minutesLeft: 10 });
    await h.startAndSync();
    h.adapter.jump(0, 30 * MINUTE);
    // Real time did not move, so neither did the server.
    h.server.offsetMs -= 30 * MINUTE;
    h.adapter.advance(1_000);
    expect(h.snap().status).toBe('active');
    expect(h.transport.pending.map((call) => call.kind)).toEqual(['sync']);
    await h.transport.respond();
    expect(h.snap().status).toBe('active');
    expect(h.session.getRemainingMs()).toBe(10 * MINUTE - 1_000);
    expect(h.server.status).toBe('in_progress');
  });

  it('is not fooled by a computer clock that is set back', async () => {
    const h = createSessionHarness({ minutesLeft: 10 });
    await h.startAndSync();
    await h.run(5_000);
    h.adapter.jump(0, -30 * MINUTE);
    h.server.offsetMs += 30 * MINUTE;
    h.adapter.advance(1_000);
    expect(h.session.getRemainingMs()).toBe(10 * MINUTE - 6_000);
    await h.run(10 * MINUTE);
    expect(h.snap().status).toBe('submitted');
  });
});
