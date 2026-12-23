import { describe, expect, it } from 'vitest';
import { EXAM, LIMITS } from '../../../../../../shared/constants';
import type { ExamQuestion, ProctorEventInput } from '../../../../../../shared/types';
import { flushPromises } from '../testing/fake-adapter';
import { MemoryStorage, apiError, createSessionHarness, networkError } from '../testing/fakes';
import { mirrorKey } from './mirror';
import { SESSION_TUNING } from './session';

const TAB_RULES = { proctoring: { detectTabSwitch: true } };

function codingQuestions(count: number): ExamQuestion[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    type: 'coding' as const,
    section: 'Coding',
    title: `Problem ${index + 1}`,
    body: 'Solve it.',
    marks: 10,
    starterCode: '',
    timeLimitMs: 10_000,
    sampleCases: [],
  }));
}

function storedEvents(count: number, wall: number): Array<{ event: ProctorEventInput; stored: boolean }> {
  return Array.from({ length: count }, (_, index) => ({
    event: {
      id: `restored-${String(index).padStart(4, '0')}`,
      type: 'paste_blocked' as const,
      clientTime: wall - 1_000,
      durationMs: null,
      questionId: 1,
      meta: { chars: index },
    },
    stored: false,
  }));
}

describe('when requests go out', () => {
  it('sends a heartbeat every EXAM.heartbeatMs, changes or not', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    await h.run(4 * EXAM.heartbeatMs);
    expect(h.transport.calls.map((call) => call.kind)).toEqual(['sync', 'sync', 'sync', 'sync', 'sync']);
    expect(h.server.log).toHaveLength(5);
    expect(h.snap().save.lastSavedAt).toBe(h.adapter.wall);
  });

  it('sends a choice at once', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'b');
    h.adapter.advance(0);
    expect(h.transport.calls).toHaveLength(2);
    expect(h.transport.last.body!.answers![0]).toMatchObject({ response: { selectedOptionIds: ['b'] } });
  });

  it('sends typed text EXAM.typingDebounceMs after the last keystroke', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    for (const text of ['d', 'de', 'def']) {
      h.session.setResponse(4, { type: 'coding', code: text });
      h.adapter.advance(1_000);
    }
    h.adapter.advance(EXAM.typingDebounceMs - 1_000 - 1);
    expect(h.transport.calls).toHaveLength(1);
    h.adapter.advance(1);
    expect(h.transport.calls).toHaveLength(2);
    expect(h.transport.last.body!.answers).toEqual([
      { questionId: 4, response: { type: 'coding', code: 'def' }, flagged: false, visited: true, seq: 3 },
    ]);
  });

  it('never has more than one request in flight, however much happens meanwhile', async () => {
    const h = createSessionHarness(TAB_RULES);
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    expect(h.transport.pending).toHaveLength(1);

    h.session.selectOption(1, 'b');
    h.session.setFlagged(3, true);
    h.session.goTo(2);
    h.adapter.switchTabAway();
    h.adapter.advance(2_000);
    h.adapter.switchTabBack();
    h.session.syncNow();
    h.adapter.advance(EXAM.heartbeatMs);
    expect(h.transport.pending).toHaveLength(1);
    expect(h.transport.calls).toHaveLength(2);

    await h.transport.respond();
    h.adapter.advance(0);
    // Everything that piled up leaves in the one next request.
    expect(h.transport.pending).toHaveLength(1);
    expect(h.transport.last.body).toMatchObject({
      currentQuestionId: 2,
      answers: [
        { questionId: 1, response: { selectedOptionIds: ['b'] } },
        { questionId: 2, visited: true },
        { questionId: 3, flagged: true },
      ],
      events: [{ type: 'tab_switch' }],
    });
    await h.transport.drain();
    expect(h.transport.maxInFlight).toBe(1);
  });

  it('ends up with the same answers on the server after any mix of changes, delays and failures', async () => {
    // A small fixed-seed generator: the run is the same every time.
    let seed = 20261222;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const h = createSessionHarness({ session: { random } });
    h.session.start();

    for (let step = 0; step < 400; step += 1) {
      const action = random();
      if (action < 0.2) h.session.selectOption(1, pick(['a', 'b', 'c']));
      else if (action < 0.35) h.session.selectOption(2, pick(['p', 'q', 'r']));
      else if (action < 0.5) h.session.setResponse(3, { type: 'subjective', text: `text ${step}` });
      else if (action < 0.6) h.session.setResponse(4, { type: 'coding', code: `print(${step})` });
      else if (action < 0.7) h.session.toggleFlagged(pick([1, 2, 3, 4]));
      else if (action < 0.8) h.session.goTo(pick([1, 2, 3, 4]));
      h.adapter.advance(Math.floor(random() * 2_500));
      await flushPromises();
      const waiting = h.transport.pending[0];
      if (waiting) {
        const outcome = random();
        if (outcome < 0.5) await h.transport.respond(waiting);
        else if (outcome < 0.65) await h.transport.fail(networkError(), waiting);
        else if (outcome < 0.8) await h.transport.loseResponse(waiting);
        // Otherwise it stays in flight a little longer (and may time out).
      }
    }
    // The network settles down.
    for (let i = 0; i < 20; i += 1) await h.run(5_000);

    expect(h.transport.maxInFlight).toBe(1);
    expect(h.snap().save).toMatchObject({ state: 'saved', unsavedCount: 0 });
    expect(h.snap().connection).toBe('online');
    for (const id of [1, 2, 3, 4]) {
      const local = h.snap().answers[id]!;
      const remote = h.server.answers.get(id)!;
      expect({ response: remote.response, flagged: remote.flagged, visited: remote.visited }).toEqual({
        response: local.response,
        flagged: local.flagged,
        visited: local.visited,
      });
      // Up to the last, still running, tick.
      expect(h.session.getTimeSpentMs(id) - h.server.timeSpentMs.get(id)!).toBeLessThanOrEqual(
        EXAM.heartbeatMs,
      );
    }
  });
});

describe('proctor events in a sync', () => {
  it('sends an event with the next sync, updates it under the same id, and stops once it is acknowledged', async () => {
    const h = createSessionHarness(TAB_RULES);
    await h.startAndSync();
    h.adapter.switchTabAway();
    h.adapter.advance(1_000);
    // Reported while the candidate is still away: someone who never returns is on record.
    expect(h.transport.pending).toHaveLength(1);
    const open = h.transport.last.body!.events!;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ type: 'tab_switch', durationMs: null, questionId: 1 });
    // The episode began with the blur, 2 ms before the page was hidden.
    expect(open[0]!.clientTime).toBe(h.adapter.wall - 1_002);
    await h.transport.respond();
    expect(h.server.violationCount).toBe(1);

    h.adapter.advance(2_000);
    h.adapter.switchTabBack();
    h.adapter.advance(0);
    const closed = h.transport.last.body!.events!;
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ id: open[0]!.id, type: 'tab_switch', durationMs: 3_002 });
    await h.transport.respond();
    expect(h.server.events.size).toBe(1);
    expect(h.server.events.get(open[0]!.id)!.durationMs).toBe(3_002);
    // One episode is one violation, however many records described it.
    expect(h.server.violationCount).toBe(1);
    expect(h.snap().violations.count).toBe(1);

    h.adapter.advance(EXAM.heartbeatMs);
    expect(h.transport.last.body!.events).toBeUndefined();
  });

  it('sends the end of an episode even when it ended while the first record was on its way', async () => {
    const h = createSessionHarness(TAB_RULES);
    await h.startAndSync();
    h.adapter.switchTabAway();
    h.adapter.advance(1_000);
    expect(h.transport.pending).toHaveLength(1);
    h.adapter.switchTabBack();
    // The acknowledgement is for the open record only.
    await h.transport.respond();
    h.adapter.advance(0);
    expect(h.transport.last.body!.events).toEqual([
      expect.objectContaining({ type: 'tab_switch', durationMs: 1_002 }),
    ]);
    await h.transport.respond();
    expect([...h.server.events.values()][0]!.durationMs).toBe(1_002);
    expect(h.snap().violations.count).toBe(1);
  });

  it('sends events again while the server does not acknowledge them, and gives up after a few answers', async () => {
    const h = createSessionHarness({ proctoring: { blockCopyPaste: true } });
    h.server.ignoreEvents = true;
    await h.startAndSync();
    h.session.editorClipboard.report('paste_blocked', { chars: 12 });
    await h.run(SESSION_TUNING.unackedEventSends * EXAM.heartbeatMs + EXAM.heartbeatMs);
    const withEvents = h.transport.calls.filter((call) => call.body?.events?.length);
    expect(withEvents).toHaveLength(SESSION_TUNING.unackedEventSends);
    expect(h.transport.last.body!.events).toBeUndefined();
  });

  it('keeps events through failed requests', async () => {
    const h = createSessionHarness(TAB_RULES);
    await h.startAndSync();
    h.adapter.switchTabAway();
    h.adapter.advance(1_000);
    h.adapter.switchTabBack();
    await h.transport.fail();
    h.adapter.advance(1_000);
    await h.transport.fail(apiError(503, 'internal_error', 'Down for a moment'));
    h.adapter.advance(2_000);
    await h.transport.fail();
    expect(h.server.events.size).toBe(0);
    await h.run(10_000);
    expect(h.server.events.size).toBe(1);
    expect([...h.server.events.values()][0]).toMatchObject({ type: 'tab_switch', durationMs: 1_002 });
    expect(h.server.violationCount).toBe(1);
  });
});

describe('splitting at the limits', () => {
  it('sends at most LIMITS.maxEventsPerSync events per request and follows up at once', async () => {
    const storage = new MemoryStorage();
    const seed = createSessionHarness({ storage });
    storage.setItem(
      mirrorKey(seed.exam.attemptId),
      JSON.stringify({
        v: 1,
        attemptId: seed.exam.attemptId,
        savedAt: seed.adapter.wall,
        currentQuestionId: 1,
        answers: {},
        timeSpentMs: {},
        events: storedEvents(120, seed.adapter.wall),
      }),
    );
    const h = createSessionHarness({ storage, proctoring: { blockCopyPaste: true } });
    const startedAt = h.adapter.mono;
    h.session.start();
    for (let i = 0; i < 5; i += 1) {
      h.adapter.advance(0);
      await flushPromises();
      if (h.transport.pending.length > 0) await h.transport.respond();
    }
    expect(h.adapter.mono).toBe(startedAt);
    expect(h.transport.calls.map((call) => call.body!.events?.length ?? 0)).toEqual([
      LIMITS.maxEventsPerSync,
      LIMITS.maxEventsPerSync,
      20,
    ]);
    expect(h.server.events.size).toBe(120);
    // Oldest first.
    expect(h.transport.calls[0]!.body!.events![0]!.id).toBe('restored-0000');
    expect(h.transport.calls[2]!.body!.events![19]!.id).toBe('restored-0119');
  });

  it('splits large answers over several requests, each well under the body limit of the server', async () => {
    const questions = codingQuestions(40);
    // No local mirror: forty copies of every change would only slow the test down.
    const h = createSessionHarness({ questions, storage: null });
    await h.startAndSync();
    const code = (id: number) => `# ${id}\n${'x = 1  # filler\n'.repeat(4_000)}`;
    for (const question of questions) {
      expect(h.session.setResponse(question.id, { type: 'coding', code: code(question.id) }).ok).toBe(true);
    }
    h.adapter.advance(EXAM.typingDebounceMs);
    for (let i = 0; i < 10 && h.transport.pending.length > 0; i += 1) {
      await h.transport.respond();
      h.adapter.advance(0);
    }
    const bodies = h.transport.calls.slice(1).map((call) => JSON.stringify(call.body).length);
    expect(bodies.length).toBeGreaterThanOrEqual(3);
    for (const size of bodies) expect(size).toBeLessThanOrEqual(SESSION_TUNING.syncBodyBytes);
    expect(SESSION_TUNING.syncBodyBytes).toBeLessThan(LIMITS.jsonBodyMaxBytes);
    expect(h.transport.maxInFlight).toBe(1);
    for (const question of questions) {
      expect(h.server.answers.get(question.id)!.response).toEqual({
        type: 'coding',
        code: code(question.id),
      });
    }
    expect(h.snap().save.unsavedCount).toBe(0);
  });
});

describe('failures and recovery', () => {
  it('retries with a delay that doubles up to the maximum', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      await h.transport.fail();
      expect(h.transport.pending).toHaveLength(0);
      h.adapter.advance(delay - 1);
      expect(h.transport.pending).toHaveLength(0);
      h.adapter.advance(1);
      expect(h.transport.pending).toHaveLength(1);
      // The same change, again.
      expect(h.transport.last.body!.answers![0]).toMatchObject({ questionId: 1, seq: 2 });
    }
    await h.transport.respond();
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
  });

  it('spreads the retries with jitter between half and the whole delay', async () => {
    const h = createSessionHarness({ session: { random: () => 0 } });
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    await h.transport.fail();
    h.adapter.advance(499);
    expect(h.transport.pending).toHaveLength(0);
    h.adapter.advance(1);
    expect(h.transport.pending).toHaveLength(1);
    await h.transport.fail();
    h.adapter.advance(999);
    expect(h.transport.pending).toHaveLength(0);
    h.adapter.advance(1);
    expect(h.transport.pending).toHaveLength(1);
  });

  it('waits as long as the server asks when it is told to slow down', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    await h.transport.fail(apiError(429, 'rate_limited', 'Too many requests', 7_000));
    h.adapter.advance(6_999);
    expect(h.transport.pending).toHaveLength(0);
    h.adapter.advance(1);
    expect(h.transport.pending).toHaveLength(1);
    expect(h.snap().status).toBe('active');
  });

  it('starts over with the short delay after a request succeeded', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    await h.transport.fail();
    h.adapter.advance(1_000);
    await h.transport.fail();
    h.adapter.advance(2_000);
    await h.transport.respond();
    h.session.selectOption(1, 'b');
    h.adapter.advance(0);
    await h.transport.fail();
    h.adapter.advance(1_000);
    expect(h.transport.pending).toHaveLength(1);
  });

  it('tells the screens that it is reconnecting, and when everything was last saved', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    const savedAt = h.adapter.wall;
    expect(h.snap()).toMatchObject({ connection: 'online', connectionMessage: null });
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    expect(h.snap().save.state).toBe('saving');
    await h.transport.fail(apiError(502, 'internal_error', 'Bad gateway'));
    expect(h.snap().connection).toBe('reconnecting');
    expect(h.snap().connectionMessage).toBe(
      'The server cannot be reached right now. Keep working: your answers are saved on this computer and are sent when the connection returns. The timer is still running.',
    );
    expect(h.snap().save).toEqual({ state: 'retrying', lastSavedAt: savedAt, unsavedCount: 1 });
    // The test goes on meanwhile.
    expect(h.session.selectOption(1, 'c').ok).toBe(true);
    expect(h.snap().editable).toBe(true);

    await h.run(1_000);
    expect(h.snap()).toMatchObject({ connection: 'online', connectionMessage: null });
    expect(h.snap().save).toEqual({ state: 'saved', lastSavedAt: h.adapter.wall, unsavedCount: 0 });
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['c'] });
  });

  it('reports offline as soon as the browser does, and sends at once when the network returns', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.adapter.setOnline(false);
    expect(h.snap().connection).toBe('offline');
    expect(h.snap().connectionMessage).toContain('You are offline.');
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000]) {
      await h.transport.fail();
      h.adapter.advance(delay);
    }
    expect(h.snap().connection).toBe('offline');
    await h.transport.fail();
    expect(h.transport.pending).toHaveLength(0);

    h.adapter.setOnline(true);
    // Not after the rest of a 30 s delay: now.
    h.adapter.advance(0);
    expect(h.transport.pending).toHaveLength(1);
    await h.transport.respond();
    expect(h.snap().connection).toBe('online');
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
  });

  it('gives up on a request without an answer after the timeout and ignores it if it answers later', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    const stuck = h.transport.last;
    h.adapter.advance(SESSION_TUNING.requestTimeoutMs - 1);
    expect(stuck.options?.signal?.aborted).toBe(false);
    expect(h.snap().connection).toBe('online');
    h.adapter.advance(1);
    expect(stuck.options?.signal?.aborted).toBe(true);
    expect(h.snap().connection).toBe('reconnecting');
    h.adapter.advance(1_000);
    // Counted as one failure, not two: the retry comes after the first, short delay.
    expect(h.transport.pending).toHaveLength(1);
    const retry = h.transport.last;
    expect(retry).not.toBe(stuck);

    h.session.selectOption(1, 'b');
    // The old request reaches the server after all. Nobody is waiting for its answer any more.
    await h.transport.respond(stuck);
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
    expect(h.snap().connection).toBe('reconnecting');
    expect(h.snap().answers[1]!.saved).toBe(false);
    await h.transport.respond(retry);
    expect(h.snap().connection).toBe('online');
    await h.run(100);
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['b'] });
  });

  it('retries at once when asked to (a "Retry now" button)', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.adapter.advance(0);
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
      await h.transport.fail();
      h.adapter.advance(delay);
    }
    await h.transport.fail();
    expect(h.transport.pending).toHaveLength(0);
    h.session.syncNow();
    expect(h.transport.pending).toHaveLength(1);
    // Asking again while it is on its way does not send a second one.
    h.session.syncNow();
    expect(h.transport.pending).toHaveLength(1);
  });

  it('catches up as soon as a background tab is shown again', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.adapter.hide();
    // Timers of a hidden tab are throttled: nothing ran for two minutes.
    h.adapter.jump(2 * 60_000);
    h.adapter.show();
    expect(h.transport.pending).toHaveLength(1);
    expect(h.session.getClockSnapshot().remainingSeconds).toBe(58 * 60);
  });
});
