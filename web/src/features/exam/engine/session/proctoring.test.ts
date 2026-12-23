import { describe, expect, it } from 'vitest';
import { EXAM } from '../../../../../../shared/constants';
import { FakeAdapter, FakeBrowserProfile, FakeField, flushPromises } from '../testing/fake-adapter';
import { PROCTORING_OFF, createSessionHarness } from '../testing/fakes';

const ALL_RULES = {
  detectTabSwitch: true,
  requireFullscreen: true,
  blockMultipleMonitors: true,
  blockCopyPaste: true,
  desktopOnly: true,
};

const externalPaste = (field = new FakeField()) => ({
  field,
  payload: { text: 'copied from a chat window', marker: null, types: ['text/plain'], files: 0 },
});

describe('violations', () => {
  it('shows a warning with the count and the limit once the candidate is back', async () => {
    const h = createSessionHarness({ proctoring: { detectTabSwitch: true, maxViolations: 3 } });
    await h.startAndSync();
    expect(h.snap().violations).toEqual({ count: 0, limit: 3 });
    h.adapter.switchTabAway();
    h.adapter.advance(4_000);
    // Counted while away, announced on return.
    expect(h.snap().violations.count).toBe(1);
    expect(h.snap().warning).toBeNull();
    h.adapter.switchTabBack();
    const warning = h.snap().warning!;
    expect(warning).toEqual({
      id: expect.any(String),
      type: 'tab_switch',
      durationMs: 4_002,
      count: 1,
      limit: 3,
      title: 'Warning 1 of 3',
      message:
        'You left the test window for 4 seconds. Switching to another tab, window or app during the test is not allowed. This has been recorded.',
      consequence: 'After 2 more violations your test will be submitted automatically.',
    });
    await h.run(500);
    // The acknowledgement of the server does not count the same episode a second time.
    expect(h.snap().violations).toEqual({ count: 1, limit: 3 });
    expect(h.snap().warning).toBe(warning);
    h.session.dismissWarning();
    expect(h.snap().warning).toBeNull();
  });

  it('adds violations the server has not confirmed yet to the count it reported', async () => {
    const h = createSessionHarness({
      violationCount: 2,
      proctoring: { detectTabSwitch: true, maxViolations: 5 },
    });
    await h.startAndSync();
    expect(h.snap().violations).toEqual({ count: 2, limit: 5 });
    h.adapter.setOnline(false);
    for (let i = 0; i < 2; i += 1) {
      h.adapter.blur();
      h.adapter.advance(1_000);
      h.adapter.focus();
      h.adapter.advance(1_000);
    }
    expect(h.snap().violations.count).toBe(4);
    expect(h.snap().warning).toMatchObject({
      type: 'focus_lost',
      count: 4,
      limit: 5,
      title: 'Warning 4 of 5',
    });
    await h.transport.fail();
    h.adapter.setOnline(true);
    await h.run(2_000);
    expect(h.server.violationCount).toBe(4);
    expect(h.snap().violations.count).toBe(4);
  });

  it('only records when the test has no limit', async () => {
    const h = createSessionHarness({ proctoring: { detectTabSwitch: true, maxViolations: 0 } });
    await h.startAndSync();
    h.adapter.switchTabAway();
    h.adapter.advance(1_000);
    h.adapter.switchTabBack();
    expect(h.snap().warning).toMatchObject({ count: 1, limit: 0, title: 'Warning', consequence: null });
  });
});

describe('blocking overlays', () => {
  it('asks for fullscreen before the test is shown and again whenever fullscreen is left', async () => {
    const h = createSessionHarness({ proctoring: { requireFullscreen: true, maxViolations: 3 } });
    await h.startAndSync();
    expect(h.snap().overlay).toEqual({
      kind: 'fullscreen',
      title: 'Enter fullscreen to continue',
      message: expect.any(String),
      actionLabel: 'Enter fullscreen',
    });
    // Not being in fullscreen yet is not a violation.
    expect(h.snap().violations.count).toBe(0);

    await expect(h.session.enterFullscreen()).resolves.toBe(true);
    expect(h.snap().overlay).toBeNull();
    const overlayFree = h.snap();
    expect(h.snap()).toBe(overlayFree);

    h.adapter.advance(5_000);
    h.adapter.setFullscreen(false);
    // The test is covered at once, before the episode is long enough to be recorded.
    expect(h.snap().overlay).toMatchObject({
      kind: 'fullscreen',
      title: 'Return to fullscreen to continue',
      actionLabel: 'Return to fullscreen',
    });
    h.adapter.advance(3_000);
    expect(h.snap().violations.count).toBe(1);
    await expect(h.session.enterFullscreen()).resolves.toBe(true);
    expect(h.snap().overlay).toBeNull();
    expect(h.snap().warning).toMatchObject({
      type: 'fullscreen_exit',
      durationMs: 3_000,
      count: 1,
      limit: 3,
    });
    await h.run(500);
    expect([...h.server.events.values()]).toEqual([
      expect.objectContaining({ type: 'fullscreen_exit', durationMs: 3_000 }),
    ]);
  });

  it('keeps the overlay when the browser refuses fullscreen', async () => {
    const h = createSessionHarness({ proctoring: { requireFullscreen: true } });
    await h.startAndSync();
    h.adapter.fullscreenAllowed = false;
    await expect(h.session.enterFullscreen()).resolves.toBe(false);
    expect(h.snap().overlay?.kind).toBe('fullscreen');
  });

  it('covers the test while an extra screen is connected', async () => {
    const h = createSessionHarness({ proctoring: { blockMultipleMonitors: true } });
    await h.startAndSync();
    expect(h.snap().overlay).toBeNull();
    h.adapter.setExtended(true);
    expect(h.snap().overlay).toEqual({
      kind: 'multiple_monitors',
      title: 'Disconnect your extra screen',
      message: expect.any(String),
      actionLabel: null,
    });
    h.adapter.advance(10_000);
    h.adapter.setExtended(false);
    expect(h.snap().overlay).toBeNull();
    expect(h.snap().warning).toMatchObject({ type: 'multiple_monitors', durationMs: 10_000 });
  });

  it('shows no overlay once the test has ended', async () => {
    const h = createSessionHarness({ proctoring: { requireFullscreen: true } });
    await h.startAndSync();
    expect(h.snap().overlay).not.toBeNull();
    h.session.submit();
    expect(h.snap().overlay).toBeNull();
  });
});

describe('notices', () => {
  it('blocks an outside paste, says so in a notice and reports it with a later sync', async () => {
    const h = createSessionHarness({ proctoring: { blockCopyPaste: true, maxViolations: 3 } });
    await h.startAndSync();
    const field = new FakeField('answer: ', 8, 8);
    const paste = h.adapter.emit('document', 'paste', externalPaste(field));
    expect(paste.defaultPrevented).toBe(true);
    expect(field.value).toBe('answer: ');
    const notice = h.snap().notice!;
    expect(notice).toMatchObject({ type: 'paste_blocked', message: expect.stringContaining('Pasting') });
    // A blocked paste is recorded, but it is not a violation.
    expect(h.snap().violations.count).toBe(0);
    expect(h.snap().warning).toBeNull();
    h.session.dismissNotice();
    expect(h.snap().notice).toBeNull();
    await h.run(500);
    expect([...h.server.events.values()].map((event) => event.type)).toEqual(['paste_blocked']);
  });

  it('lets text copied inside the test be pasted inside the test', async () => {
    const h = createSessionHarness({ proctoring: { blockCopyPaste: true } });
    await h.startAndSync();
    const copy = h.adapter.emit('document', 'copy', { field: new FakeField('def solve(): pass', 0, 12) });
    expect(copy.written?.marker).toEqual(expect.any(String));
    const field = new FakeField();
    h.adapter.emit('document', 'paste', {
      field,
      payload: {
        text: copy.written!.notice,
        marker: copy.written!.marker,
        types: ['text/plain'],
        files: 0,
      },
    });
    expect(field.value).toBe('def solve():');
    expect(h.snap().notice).toBeNull();
    await h.run(EXAM.heartbeatMs);
    expect(h.server.events.size).toBe(0);
  });

  it('hands the code editor a clipboard source that follows the rules of the test', async () => {
    const on = createSessionHarness({ proctoring: { blockCopyPaste: true } });
    await on.startAndSync();
    expect(on.session.editorClipboard.isEnabled('paste_blocked')).toBe(true);
    on.session.editorClipboard.report('paste_blocked', { chars: 120, source: 'editor' });
    expect(on.snap().notice?.type).toBe('paste_blocked');
    await on.run(EXAM.typingDebounceMs);
    expect([...on.server.events.values()][0]).toMatchObject({
      type: 'paste_blocked',
      meta: { chars: 120, source: 'editor' },
      questionId: 1,
    });

    const off = createSessionHarness();
    await off.startAndSync();
    expect(off.session.editorClipboard.isEnabled('paste_blocked')).toBe(false);
    off.session.editorClipboard.report('paste_blocked', { chars: 120 });
    expect(off.snap().notice).toBeNull();
  });
});

describe('every rule switched off', () => {
  it('blocks nothing, shows nothing and reports nothing', async () => {
    const h = createSessionHarness({ proctoring: PROCTORING_OFF });
    await h.startAndSync();
    expect(h.snap().overlay).toBeNull();

    h.adapter.switchTabAway();
    h.adapter.advance(5_000);
    h.adapter.switchTabBack();
    h.adapter.blur();
    h.adapter.advance(5_000);
    h.adapter.focus();
    h.adapter.setFullscreen(true);
    h.adapter.setFullscreen(false);
    h.adapter.advance(5_000);
    h.adapter.setExtended(true);
    h.adapter.advance(5_000);
    const field = new FakeField();
    const paste = h.adapter.emit('document', 'paste', externalPaste(field));
    const copy = h.adapter.emit('document', 'copy', { field: null });
    const menu = h.adapter.emit('document', 'contextmenu');
    expect(paste.defaultPrevented).toBe(false);
    expect(copy.defaultPrevented).toBe(false);
    expect(menu.defaultPrevented).toBe(false);

    await h.run(2 * EXAM.heartbeatMs);
    const snapshot = h.snap();
    expect(snapshot.overlay).toBeNull();
    expect(snapshot.warning).toBeNull();
    expect(snapshot.notice).toBeNull();
    expect(snapshot.violations).toEqual({ count: 0, limit: 0 });
    expect(snapshot.editable).toBe(true);
    expect(h.transport.calls.length).toBeGreaterThan(2);
    for (const call of h.transport.calls) expect(call.body!.events).toBeUndefined();
    expect(h.server.events.size).toBe(0);
  });

  it('reports the same actions when the rules are on', async () => {
    // The counterpart of the test above: its silence is not an accident of the test set-up.
    const h = createSessionHarness({ proctoring: { ...ALL_RULES, maxViolations: 0 } });
    h.adapter.fullscreen = true;
    await h.startAndSync();
    h.adapter.switchTabAway();
    h.adapter.advance(5_000);
    h.adapter.switchTabBack();
    await h.run(1_000);
    h.adapter.setFullscreen(false);
    h.adapter.advance(5_000);
    h.adapter.setFullscreen(true);
    await h.run(3_000);
    h.adapter.setExtended(true);
    h.adapter.advance(5_000);
    h.adapter.setExtended(false);
    h.adapter.emit('document', 'paste', externalPaste());
    await h.run(EXAM.heartbeatMs);
    expect([...h.server.events.values()].map((event) => event.type).sort()).toEqual([
      'fullscreen_exit',
      'multiple_monitors',
      'paste_blocked',
      'tab_switch',
    ]);
    expect(h.server.violationCount).toBe(3);
  });
});

describe('the same test in two tabs', () => {
  async function twoTabs() {
    const profile = new FakeBrowserProfile();
    const first = createSessionHarness({ adapter: new FakeAdapter(profile) });
    first.session.start();
    await flushPromises();
    first.adapter.advance(0);
    await first.transport.respond();
    // A duplicated tab: same storage, same token, same server.
    const second = createSessionHarness({
      adapter: new FakeAdapter(profile),
      server: first.server,
      storage: first.storage,
    });
    first.server.adapter = first.adapter;
    second.session.start();
    await flushPromises();
    return { first, second };
  }

  it('blocks the second tab completely and records it from the first', async () => {
    const { first, second } = await twoTabs();
    expect(second.snap().overlay).toEqual({
      kind: 'second_tab',
      title: 'This test is already open in another tab',
      message: expect.any(String),
      actionLabel: null,
    });
    expect(second.snap().editable).toBe(false);
    expect(second.session.selectOption(1, 'a')).toEqual({
      ok: false,
      reason: 'read_only',
      message: 'Answers cannot be changed in this tab right now.',
    });
    second.session.submit();
    second.session.syncNow();
    second.adapter.advance(2 * EXAM.heartbeatMs);
    await flushPromises();
    expect(second.transport.calls).toHaveLength(0);
    // The blocked tab does not touch the backup of the running one.
    first.session.setResponse(3, { type: 'subjective', text: 'in the first tab' });
    second.session.goTo(2);
    second.adapter.emit('window', 'pagehide', { persisted: false });
    expect(first.storage!.dump()).toContain('in the first tab');
    expect(second.transport.calls).toHaveLength(0);

    expect(first.snap().overlay).toBeNull();
    expect(first.snap().notice).toMatchObject({ type: 'second_tab' });
    await first.run(EXAM.typingDebounceMs);
    expect([...first.server.events.values()].map((event) => event.type)).toEqual(['second_tab']);
  });

  it('takes over when the first tab is closed: loads what that tab saved, then carries on', async () => {
    const { first, second } = await twoTabs();
    first.session.selectOption(1, 'b');
    await first.run(100);
    first.session.setResponse(3, { type: 'subjective', text: 'never sent by the first tab' });
    expect(second.snap().answers[1]!.response).toBeNull();

    first.adapter.closeTab();
    await flushPromises();
    expect(second.snap().overlay).toBeNull();
    expect(second.snap().editable).toBe(true);
    // The unsent text comes from the backup at once...
    expect(second.snap().answers[3]).toMatchObject({
      response: { text: 'never sent by the first tab' },
      saved: false,
    });
    second.adapter.advance(0);
    // ...and the saved answers from the server, before anything is sent.
    expect(second.transport.calls.map((call) => call.kind)).toEqual(['fetchExam']);
    await second.transport.respond();
    expect(second.snap().answers[1]).toMatchObject({ response: { selectedOptionIds: ['b'] }, saved: true });

    second.session.selectOption(2, 'q');
    await second.run(100);
    expect(second.transport.calls.slice(1).every((call) => call.kind === 'sync')).toBe(true);
    expect(second.server.answers.get(3)!.response).toEqual({
      type: 'subjective',
      text: 'never sent by the first tab',
    });
    expect(second.server.answers.get(2)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['q'] });
    expect(second.server.answers.get(1)!.response).toEqual({ type: 'mcq', selectedOptionIds: ['b'] });
    expect(second.snap().save.unsavedCount).toBe(0);
  });

  it('retries the reload of the attempt after a takeover until it works', async () => {
    const { first, second } = await twoTabs();
    first.adapter.closeTab();
    await flushPromises();
    second.adapter.advance(0);
    await second.transport.fail();
    expect(second.snap().connection).toBe('reconnecting');
    second.adapter.advance(1_000);
    expect(second.transport.last.kind).toBe('fetchExam');
    await second.transport.respond();
    second.adapter.advance(0);
    expect(second.transport.last.kind).toBe('sync');
    expect(second.snap().connection).toBe('online');
  });
});
