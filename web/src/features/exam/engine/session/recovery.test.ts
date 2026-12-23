import { describe, expect, it } from 'vitest';
import { EXAM, LIMITS } from '../../../../../../shared/constants';
import { MemoryStorage, apiError, createSessionHarness, reloadHarness } from '../testing/fakes';
import { mirrorKey } from './mirror';

const ATTEMPT_ID = 77;
const KEY = mirrorKey(ATTEMPT_ID);
const HOUR = 3_600_000;

interface StoredMirror {
  v: number;
  attemptId: number;
  savedAt: number;
  currentQuestionId: number | null;
  answers: Record<number, { response: unknown; flagged: boolean; visited: boolean; seq: number }>;
  timeSpentMs: Record<number, number>;
  events: Array<{ event: { id: string; type: string }; stored: boolean }>;
}

function mirrorWith(storage: MemoryStorage, data: Record<string, unknown>, key = KEY): void {
  storage.setItem(
    key,
    JSON.stringify({
      v: 1,
      attemptId: ATTEMPT_ID,
      savedAt: Date.UTC(2026, 11, 22, 9, 0, 0),
      currentQuestionId: null,
      answers: {},
      timeSpentMs: {},
      events: [],
      ...data,
    }),
  );
}

describe('the local backup', () => {
  it('uses one localStorage key per attempt', () => {
    expect(KEY).toBe('ctp:exam:77');
    expect(mirrorKey(78)).not.toBe(KEY);
  });

  it('writes every change at once, before any request', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    h.session.setResponse(3, { type: 'subjective', text: 'draft' });
    h.session.setFlagged(2, true);
    h.session.goTo(4);
    const mirror = h.storage!.json<StoredMirror>(KEY)!;
    expect(mirror).toMatchObject({
      v: 1,
      attemptId: ATTEMPT_ID,
      savedAt: h.adapter.wall,
      currentQuestionId: 4,
    });
    expect(mirror.answers).toEqual({
      2: { response: null, flagged: true, visited: false, seq: 1 },
      3: { response: { type: 'subjective', text: 'draft' }, flagged: false, visited: true, seq: 1 },
      4: { response: null, flagged: false, visited: true, seq: 1 },
    });
    expect(h.transport.calls).toHaveLength(1);
  });

  it('holds only what the server has not acknowledged', async () => {
    const h = createSessionHarness({ proctoring: { blockCopyPaste: true } });
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    h.session.editorClipboard.report('paste_blocked', { chars: 40 });
    expect(Object.keys(h.storage!.json<StoredMirror>(KEY)!.answers)).toEqual(['1']);
    expect(h.storage!.json<StoredMirror>(KEY)!.events).toHaveLength(1);
    await h.run(EXAM.heartbeatMs);
    const mirror = h.storage!.json<StoredMirror>(KEY)!;
    expect(mirror.answers).toEqual({});
    expect(mirror.events).toEqual([]);
    expect(mirror.timeSpentMs).toEqual({});
  });

  it('keeps the time per question that has not been sent yet', async () => {
    const h = createSessionHarness();
    await h.startAndSync();
    await h.run(4_000);
    h.session.goTo(2);
    expect(h.storage!.json<StoredMirror>(KEY)!.timeSpentMs).toEqual({ 1: 4_000 });
  });
});

describe('recovery after a reload', () => {
  it('restores unsent changes from the backup and sends them with the first sync', async () => {
    const first = createSessionHarness();
    await first.startAndSync();
    first.session.selectOption(1, 'b');
    await first.run(100);
    first.session.setResponse(3, { type: 'subjective', text: 'typed, then the tab was closed' });
    first.session.setFlagged(2, true);
    first.session.goTo(3);
    await first.run(1_000, { respond: false });
    expect(first.server.answers.get(3)!.response).toBeNull();

    const second = reloadHarness(first);
    // Before a single request: the screen shows the work again.
    expect(second.snap().currentQuestionId).toBe(3);
    expect(second.snap().answers[1]).toMatchObject({ response: { selectedOptionIds: ['b'] }, saved: true });
    expect(second.snap().answers[3]).toMatchObject({
      response: { type: 'subjective', text: 'typed, then the tab was closed' },
      visited: true,
      saved: false,
    });
    expect(second.snap().answers[2]).toMatchObject({ flagged: true, saved: false });
    expect(second.snap().save.unsavedCount).toBe(2);

    second.session.start();
    second.adapter.advance(0);
    expect(second.transport.last.body).toMatchObject({
      currentQuestionId: 3,
      answers: [
        { questionId: 2, flagged: true, seq: 1 },
        { questionId: 3, response: { text: 'typed, then the tab was closed' }, seq: 1 },
      ],
      // Written to the backup when the old page was hidden.
      timeSpentMs: { 1: 100, 3: 1_000 },
    });
    await second.transport.respond();
    expect(second.server.answers.get(3)!.response).toEqual({
      type: 'subjective',
      text: 'typed, then the tab was closed',
    });
    expect(second.server.answers.get(2)!.flagged).toBe(true);
    expect(second.snap().save.unsavedCount).toBe(0);
    expect(second.storage!.json<StoredMirror>(KEY)!.answers).toEqual({});
  });

  it('loses no answer when the browser crashes, only the last seconds of time accounting', async () => {
    const first = createSessionHarness();
    await first.startAndSync();
    first.session.setResponse(4, { type: 'coding', code: 'print("saved by the backup")' });
    first.session.goTo(4);
    await first.run(1_200, { respond: false });
    // No pagehide, no last request: the process is simply gone.
    const second = reloadHarness(first, { crash: true });
    expect(second.snap().answers[4]).toMatchObject({
      response: { code: 'print("saved by the backup")' },
      saved: false,
    });
    expect(second.snap().currentQuestionId).toBe(4);
    expect(second.session.getTimeSpentMs(4)).toBe(0);
    await second.startAndSync();
    expect(second.server.answers.get(4)!.response).toEqual({
      type: 'coding',
      code: 'print("saved by the backup")',
    });
  });

  it('continues the seq where the backup left off, so that later changes still win on the server', async () => {
    const first = createSessionHarness();
    await first.startAndSync();
    for (const text of ['a', 'ab', 'abc']) first.session.setResponse(3, { type: 'subjective', text });
    const second = reloadHarness(first);
    await second.startAndSync();
    second.session.setResponse(3, { type: 'subjective', text: 'abcd' });
    await second.run(EXAM.typingDebounceMs);
    expect(second.server.answers.get(3)).toMatchObject({ seq: 4, response: { text: 'abcd' } });
  });

  it('lets the higher seq win, question by question', () => {
    const storage = new MemoryStorage();
    mirrorWith(storage, {
      answers: {
        // Older than what the server has: an acknowledgement that was never written back.
        1: { response: { type: 'mcq', selectedOptionIds: ['a'] }, flagged: true, visited: true, seq: 3 },
        // The same seq: the server's copy is the confirmed one.
        2: { response: { type: 'mcq', selectedOptionIds: ['p'] }, flagged: false, visited: true, seq: 2 },
        // Newer: the server never saw it.
        3: {
          response: { type: 'subjective', text: 'from the backup' },
          flagged: false,
          visited: true,
          seq: 6,
        },
      },
    });
    const h = createSessionHarness({
      storage,
      answers: {
        1: { response: { type: 'mcq', selectedOptionIds: ['c'] }, visited: true, seq: 5 },
        2: { response: { type: 'mcq', selectedOptionIds: ['q', 'r'] }, visited: true, seq: 2 },
        3: { response: { type: 'subjective', text: 'from the server' }, visited: true, seq: 5 },
      },
    });
    expect(h.snap().answers[1]).toMatchObject({
      response: { selectedOptionIds: ['c'] },
      flagged: false,
      saved: true,
    });
    expect(h.snap().answers[2]).toMatchObject({ response: { selectedOptionIds: ['q', 'r'] }, saved: true });
    expect(h.snap().answers[3]).toMatchObject({ response: { text: 'from the backup' }, saved: false });
    h.session.start();
    h.adapter.advance(0);
    expect(h.transport.last.body!.answers).toEqual([
      {
        questionId: 3,
        response: { type: 'subjective', text: 'from the backup' },
        flagged: false,
        visited: true,
        seq: 6,
      },
    ]);
  });

  it('restores events and time totals and sends them', async () => {
    const storage = new MemoryStorage();
    mirrorWith(storage, {
      currentQuestionId: 2,
      timeSpentMs: { 1: 42_000, 2: 5_000 },
      events: [
        {
          event: {
            id: 'event-from-before',
            type: 'tab_switch',
            clientTime: Date.UTC(2026, 11, 22, 8, 59, 0),
            durationMs: 9_000,
            questionId: 1,
            meta: { endedBy: 'pagehide' },
          },
          stored: false,
        },
      ],
    });
    const h = createSessionHarness({
      storage,
      proctoring: { detectTabSwitch: true },
      answers: { 1: { timeSpentMs: 50_000, visited: true, seq: 1 }, 2: { visited: true, seq: 1 } },
    });
    // The server's total for question 1 is the larger one.
    expect(h.session.getTimeSpentMs(1)).toBe(50_000);
    expect(h.session.getTimeSpentMs(2)).toBe(5_000);
    expect(h.snap().currentQuestionId).toBe(2);
    // The violation the server has not counted yet is part of the number on screen.
    expect(h.snap().violations.count).toBe(1);
    await h.startAndSync();
    expect(h.transport.calls[0]!.body).toMatchObject({
      currentQuestionId: 2,
      timeSpentMs: { 2: 5_000 },
      events: [{ id: 'event-from-before', type: 'tab_switch', durationMs: 9_000 }],
    });
    expect(h.server.events.has('event-from-before')).toBe(true);
    expect(h.snap().violations.count).toBe(1);
  });

  it('records the reload itself', async () => {
    const first = createSessionHarness();
    await first.startAndSync();
    const second = reloadHarness(first);
    await second.startAndSync();
    expect(second.transport.calls[0]!.body!.events).toEqual([
      expect.objectContaining({ type: 'page_reload', meta: expect.objectContaining({ navType: 'reload' }) }),
    ]);
    expect([...second.server.events.values()].map((event) => event.type)).toEqual(['page_reload']);
  });

  it('does not bring back answers once the server has confirmed the end', async () => {
    const first = createSessionHarness();
    await first.startAndSync();
    first.session.setResponse(3, { type: 'subjective', text: 'final' });
    first.session.submit();
    await first.transport.respond();
    expect(first.storage!.getItem(KEY)).toBeNull();
  });

  it('picks the unsent work up again when the same browser resumes after "opened elsewhere"', async () => {
    const first = createSessionHarness();
    await first.startAndSync();
    first.session.setResponse(3, { type: 'subjective', text: 'not lost' });
    first.adapter.advance(EXAM.typingDebounceMs);
    await first.transport.fail(apiError(401, 'session_superseded', 'Opened elsewhere.'));
    const second = reloadHarness(first);
    expect(second.snap().answers[3]).toMatchObject({ response: { text: 'not lost' }, saved: false });
    await second.startAndSync();
    expect(second.server.answers.get(3)!.response).toEqual({ type: 'subjective', text: 'not lost' });
  });
});

describe('a backup that cannot be used', () => {
  it('ignores the backup of another attempt', async () => {
    const storage = new MemoryStorage();
    const other = {
      3: { response: { type: 'subjective', text: 'someone else' }, flagged: false, visited: true, seq: 9 },
    };
    // Another attempt on this computer, an hour ago...
    mirrorWith(
      storage,
      { attemptId: 78, answers: other, savedAt: Date.UTC(2026, 11, 22, 8, 0, 0) },
      mirrorKey(78),
    );
    // ...and data of another attempt under this attempt's key.
    mirrorWith(storage, { attemptId: 78, answers: other });
    const h = createSessionHarness({ storage });
    expect(h.snap().answers[3]).toMatchObject({ response: null, saved: true });
    expect(storage.getItem(KEY)).toBeNull();
    // The other attempt may still be running in another tab: its backup is not touched.
    expect(storage.json<StoredMirror>(mirrorKey(78))!.answers[3]!.seq).toBe(9);
    await h.startAndSync();
    expect(h.server.answers.get(3)!.response).toBeNull();
    expect(storage.json<StoredMirror>(KEY)!.attemptId).toBe(ATTEMPT_ID);
  });

  it.each([
    ['text that is not JSON', '{"v":1,"attemptId":77,"answers":{"3":'],
    ['a JSON value that is not an object', '[1,2,3]'],
    ['another version of the format', JSON.stringify({ v: 2, attemptId: 77, answers: {} })],
    ['an empty string', ''],
  ])('drops a corrupt backup (%s) and carries on', async (_name, text) => {
    const storage = new MemoryStorage();
    storage.setItem(KEY, text);
    const h = createSessionHarness({ storage });
    expect(h.snap().status).toBe('active');
    expect(h.snap().save.unsavedCount).toBe(0);
    await h.startAndSync();
    h.session.selectOption(1, 'a');
    await h.run(100);
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['a'] });
    expect(h.snap().localBackup).toBe(true);
    expect(storage.json<StoredMirror>(KEY)).toMatchObject({ v: 1, attemptId: ATTEMPT_ID });
  });

  it('drops the parts of a damaged backup that the server would reject, and keeps the rest', async () => {
    const storage = new MemoryStorage();
    mirrorWith(storage, {
      currentQuestionId: 999,
      answers: {
        1: {
          response: { type: 'mcq', selectedOptionIds: ['a', 'b'] },
          flagged: false,
          visited: true,
          seq: 4,
        },
        2: { response: { type: 'mcq', selectedOptionIds: ['nope'] }, flagged: false, visited: true, seq: 4 },
        3: { response: { type: 'coding', code: 'wrong type' }, flagged: false, visited: true, seq: 4 },
        4: {
          response: { type: 'coding', code: 'x'.repeat(LIMITS.codeMaxBytes + 1) },
          flagged: false,
          visited: true,
          seq: 4,
        },
        999: { response: null, flagged: true, visited: true, seq: 4 },
      },
      timeSpentMs: { 1: -5, 2: 'long', 3: 7_000, 999: 1_000 },
      events: [
        { event: { id: 'short', type: 'tab_switch', clientTime: 1, durationMs: null }, stored: false },
        {
          event: { id: 'made-up-type-1', type: 'keystroke_logged', clientTime: 1, durationMs: null },
          stored: false,
        },
        {
          event: { id: 'server-type-01', type: 'session_takeover', clientTime: 1, durationMs: null },
          stored: false,
        },
        { event: { id: 'no-time-00001', type: 'tab_switch', clientTime: 'yesterday' }, stored: false },
        {
          event: { id: 'good-event-01', type: 'page_reload', clientTime: 1_797_930_000_000, durationMs: -3 },
          stored: false,
        },
        'not an event',
      ],
    });
    const h = createSessionHarness({ storage });
    for (const id of [1, 2, 3, 4])
      expect(h.snap().answers[id]).toMatchObject({ response: null, saved: true });
    expect(h.snap().currentQuestionId).toBe(1);
    expect(h.session.getTimeSpentMs(1)).toBe(0);
    expect(h.session.getTimeSpentMs(3)).toBe(7_000);
    await h.startAndSync();
    const body = h.transport.calls[0]!.body!;
    expect(body.answers).toEqual([expect.objectContaining({ questionId: 1, response: null, seq: 1 })]);
    expect(body.timeSpentMs).toEqual({ 3: 7_000 });
    expect(body.events).toEqual([
      {
        id: 'good-event-01',
        type: 'page_reload',
        clientTime: 1_797_930_000_000,
        durationMs: null,
        questionId: null,
        meta: null,
      },
    ]);
    expect(h.snap().status).toBe('active');
  });

  it('keeps working when localStorage is full', async () => {
    const storage = new MemoryStorage();
    storage.failWrites = true;
    const h = createSessionHarness({ storage });
    await h.startAndSync();
    expect(h.session.setResponse(3, { type: 'subjective', text: 'no room on this disk' }).ok).toBe(true);
    expect(h.snap().localBackup).toBe(false);
    h.adapter.advance(EXAM.typingDebounceMs);
    await h.transport.fail();
    // The text for the candidate no longer promises a copy on this computer.
    expect(h.snap().connectionMessage).toBe(
      'The server cannot be reached right now. Keep this page open: your answers are sent when the connection returns. The timer is still running.',
    );
    await h.run(1_000);
    expect(h.server.answers.get(3)!.response).toEqual({ type: 'subjective', text: 'no room on this disk' });

    // Room again (another tab cleared something): the backup resumes with the next change.
    storage.failWrites = false;
    h.session.selectOption(1, 'a');
    expect(h.snap().localBackup).toBe(true);
    expect(storage.json<StoredMirror>(KEY)!.answers[1]).toMatchObject({ seq: 2 });
  });

  it('keeps working when reading localStorage throws', async () => {
    const storage = new MemoryStorage();
    storage.failReads = true;
    storage.failWrites = true;
    const h = createSessionHarness({ storage });
    await h.startAndSync();
    h.session.selectOption(1, 'c');
    await h.run(100);
    expect(h.snap()).toMatchObject({ status: 'active', localBackup: false });
    expect(h.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['c'] });
    h.session.submit();
    await h.transport.respond();
    expect(h.snap().status).toBe('submitted');
  });

  it('keeps working without any localStorage', async () => {
    const h = createSessionHarness({ storage: null });
    expect(h.snap().localBackup).toBe(false);
    await h.startAndSync();
    h.session.setResponse(4, { type: 'coding', code: 'print(1)' });
    await h.run(EXAM.typingDebounceMs);
    expect(h.server.answers.get(4)!.response).toEqual({ type: 'coding', code: 'print(1)' });
    h.session.submit();
    await h.transport.respond();
    expect(h.snap()).toMatchObject({ status: 'submitted', localBackup: false });
  });

  it('clears out old backups of other attempts, and nothing else', () => {
    const storage = new MemoryStorage();
    const now = Date.UTC(2026, 11, 22, 9, 0, 0);
    mirrorWith(storage, { attemptId: 5, savedAt: now - 49 * HOUR }, mirrorKey(5));
    mirrorWith(storage, { attemptId: 6, savedAt: now - 47 * HOUR }, mirrorKey(6));
    storage.setItem(mirrorKey(7), 'unreadable');
    storage.setItem('theme', 'dark');
    storage.setItem('ctp:admin:draft', '{"savedAt":0}');
    createSessionHarness({ storage });
    expect(storage.getItem(mirrorKey(5))).toBeNull();
    expect(storage.getItem(mirrorKey(7))).toBeNull();
    expect(storage.getItem(mirrorKey(6))).not.toBeNull();
    expect(storage.getItem('theme')).toBe('dark');
    expect(storage.getItem('ctp:admin:draft')).toBe('{"savedAt":0}');
  });
});
