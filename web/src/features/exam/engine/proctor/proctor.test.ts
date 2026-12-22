import { describe, expect, it } from 'vitest';
import {
  CLIENT_EVENT_TYPES,
  EVENT_RULE,
  PROCTOR_EVENTS,
  PROCTOR_TUNING,
  type ProctorEventType,
} from '../../../../../../shared/proctor';
import type { ProctorEventInput, ProctoringSettings } from '../../../../../../shared/types';
import { FakeAdapter, FakeBrowserProfile, FakeField, flushPromises } from '../testing/fake-adapter';
import { CLIPBOARD_NOTICE } from './clipboard';
import { PROCTOR_INTERNALS, createProctor } from './proctor';
import { BLOCKED_SHORTCUTS, comboOf } from './shortcuts';
import type { ProctorEmitInfo, ProctorOptions, ProctorState } from './types';

const D = PROCTOR_TUNING.awayDebounceMs;
const GRACE = PROCTOR_INTERNALS.fullscreenGraceMs;

const ALL_OFF: ProctoringSettings = {
  detectTabSwitch: false,
  requireFullscreen: false,
  blockMultipleMonitors: false,
  blockCopyPaste: false,
  desktopOnly: false,
  maxViolations: 0,
};
const ALL_ON: ProctoringSettings = {
  detectTabSwitch: true,
  requireFullscreen: true,
  blockMultipleMonitors: true,
  blockCopyPaste: true,
  desktopOnly: true,
  maxViolations: 5,
};

interface Recorded {
  event: ProctorEventInput;
  info: ProctorEmitInfo;
}

function setup(
  rules: Partial<ProctoringSettings> = { detectTabSwitch: true },
  extra: Partial<ProctorOptions> = {},
  adapter = new FakeAdapter().withoutLocks(),
) {
  const records: Recorded[] = [];
  const states: ProctorState[] = [];
  const proctor = createProctor(
    {
      proctoring: { ...ALL_OFF, ...rules },
      attemptKey: '1',
      onEvent: (event, info) => records.push({ event: structuredClone(event), info }),
      onStateChange: (state) => states.push(state),
      ...extra,
    },
    adapter,
  );
  const events = () => records.map((record) => record.event);
  const finals = () => records.filter((record) => record.info.final).map((record) => record.event);
  const ids = () => new Set(records.map((record) => record.event.id));
  return { adapter, proctor, records, states, events, finals, ids };
}

const external = (text: string, types = ['text/plain']) => ({ text, marker: null, types, files: 0 });

describe('leaving the test', () => {
  it('ignores a focus loss shorter than the debounce', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.blur();
    adapter.advance(D - 50);
    adapter.focus();
    adapter.advance(5_000);
    expect(records).toEqual([]);
    expect(proctor.getState().away).toBe(false);
  });

  it('focus_lost: an early record at the debounce, then a final record with the same id and the duration', () => {
    const { adapter, proctor, records } = setup({ detectTabSwitch: true }, { currentQuestionId: () => 42 });
    proctor.start();
    const startedAt = adapter.wall;
    adapter.blur();
    adapter.advance(D - 1);
    expect(records).toEqual([]);
    adapter.advance(1);
    expect(records).toHaveLength(1);
    expect(records[0]!.event).toEqual({
      id: expect.any(String),
      type: 'focus_lost',
      clientTime: startedAt,
      durationMs: null,
      questionId: 42,
      meta: null,
    });
    expect(records[0]!.info).toEqual({ isNew: true, severity: 'violation', final: false });
    expect(proctor.getState()).toMatchObject({ away: true, awayKind: 'focus_lost' });

    adapter.advance(2_600);
    adapter.focus();
    expect(records).toHaveLength(2);
    expect(records[1]!.event).toMatchObject({
      id: records[0]!.event.id,
      type: 'focus_lost',
      clientTime: startedAt,
      durationMs: 3_000,
    });
    expect(records[1]!.info).toEqual({ isNew: false, severity: 'violation', final: true });
    expect(proctor.getState()).toMatchObject({ away: false, awayKind: null });
  });

  it('tab_switch: blur, then hidden; the page was hidden, so it is a tab switch', () => {
    const { adapter, proctor, records, events } = setup();
    proctor.start();
    adapter.switchTabAway();
    adapter.advance(D - 3);
    expect(records).toEqual([]);
    adapter.advance(1);
    expect(events()[0]).toMatchObject({ type: 'tab_switch', durationMs: null });
    adapter.advance(1_600);
    adapter.switchTabBack();
    expect(events()[1]).toMatchObject({ id: events()[0]!.id, type: 'tab_switch', durationMs: D + 1_600 });
  });

  it('a 150 ms tab switch is ignored', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.switchTabAway();
    adapter.advance(150);
    adapter.switchTabBack();
    adapter.advance(5_000);
    expect(records).toEqual([]);
  });

  it('turns focus_lost into tab_switch under the same id when the page becomes hidden later', () => {
    const { adapter, proctor, records, events, ids } = setup();
    proctor.start();
    adapter.blur();
    adapter.advance(1_000);
    expect(events()[0]).toMatchObject({ type: 'focus_lost', durationMs: null });
    adapter.hide();
    // Re-sent at once: someone who never comes back is on record as a tab switch.
    expect(records[1]).toMatchObject({
      event: { type: 'tab_switch', durationMs: null, meta: { pageHidden: true } },
      info: { isNew: false, final: false },
    });
    expect(proctor.getState().awayKind).toBe('tab_switch');
    adapter.advance(2_000);
    adapter.switchTabBack();
    // The server keeps the type of a record it already has, so the details carry the upgrade too.
    expect(events()[2]).toMatchObject({ type: 'tab_switch', durationMs: 3_000, meta: { pageHidden: true } });
    expect(ids().size).toBe(1);
  });

  it('ends only when the page is visible AND focused, whatever the order of the events', () => {
    const first = setup();
    first.proctor.start();
    first.adapter.switchTabAway();
    first.adapter.advance(1_000);
    first.adapter.show();
    expect(first.finals()).toEqual([]);
    first.adapter.focus();
    expect(first.finals()).toHaveLength(1);

    const second = setup();
    second.proctor.start();
    second.adapter.switchTabAway();
    second.adapter.advance(1_000);
    second.adapter.focus();
    expect(second.finals()).toEqual([]);
    second.adapter.show();
    expect(second.finals()).toHaveLength(1);
  });

  it('focus moving into a child frame is not leaving (blur fires, document.hasFocus() stays true)', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.emit('window', 'blur');
    adapter.advance(5_000);
    expect(records).toEqual([]);
  });

  it('the watchdog catches a focus loss for which no blur event was delivered', () => {
    const { adapter, proctor, events } = setup();
    proctor.start();
    adapter.focused = false;
    adapter.advance(PROCTOR_INTERNALS.watchdogMs + D + 100);
    expect(events()[0]).toMatchObject({ type: 'focus_lost', durationMs: null });
  });

  it('a reload (hidden, then pagehide right away) produces nothing', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.hide();
    adapter.advance(20);
    adapter.emit('window', 'pagehide', { persisted: false });
    expect(records).toEqual([]);
  });

  it('pagehide during a confirmed episode ends it and says why', () => {
    const { adapter, proctor, finals } = setup();
    proctor.start();
    adapter.switchTabAway();
    adapter.advance(60_000);
    adapter.emit('window', 'pagehide', { persisted: false });
    expect(finals()[0]).toMatchObject({
      type: 'tab_switch',
      durationMs: 60_002,
      meta: { endedBy: 'pagehide' },
    });
    // The session calls it again before its last flush; nothing is closed twice.
    proctor.handlePageHide(false);
    expect(finals()).toHaveLength(1);
  });

  it('throttled background timers: the episode is still recorded on return, with its full duration', () => {
    const { adapter, proctor, records, finals, ids } = setup();
    proctor.start();
    adapter.switchTabAway();
    adapter.jump(45_000);
    expect(records).toEqual([]);
    adapter.switchTabBack();
    expect(ids().size).toBe(1);
    expect(finals()).toHaveLength(1);
    expect(finals()[0]).toMatchObject({ type: 'tab_switch', durationMs: 45_002 });
  });

  it('throttled timers, visibility and focus restored together: a single final record that is new', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.switchTabAway();
    adapter.jump(45_000);
    adapter.focused = true;
    adapter.show();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: { type: 'tab_switch', durationMs: 45_002 },
      info: { isNew: true, final: true, severity: 'violation' },
    });
  });

  it('a blur-only episode inside the grace period after a fullscreen transition is ignored; a longer one is not', async () => {
    const { adapter, proctor, records, events } = setup({ detectTabSwitch: true, requireFullscreen: true });
    proctor.start();
    await proctor.requestFullscreen();
    adapter.advance(100);
    adapter.blur();
    adapter.advance(GRACE - 300);
    adapter.focus();
    expect(records).toEqual([]);

    adapter.advance(10_000);
    await proctor.exitFullscreen();
    await proctor.requestFullscreen();
    adapter.advance(100);
    adapter.blur();
    adapter.advance(GRACE + D - 101);
    expect(events().filter((event) => event.type === 'focus_lost')).toEqual([]);
    adapter.advance(1);
    expect(events().filter((event) => event.type === 'focus_lost')).toHaveLength(1);
  });

  it('"Leave site?" answered with Cancel is not recorded: the page\'s own dialog took the focus', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.emit('window', 'beforeunload');
    adapter.advance(30);
    adapter.blur();
    adapter.advance(3_000);
    adapter.focus();
    adapter.advance(5_000);
    expect(records).toEqual([]);
  });

  it('"Leave site?" left open for longer than the limit is an ordinary focus loss', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.emit('window', 'beforeunload');
    adapter.blur();
    adapter.advance(PROCTOR_INTERNALS.unloadPromptMaxMs - 1);
    expect(records).toEqual([]);
    adapter.advance(1);
    expect(records[0]).toMatchObject({
      event: { type: 'focus_lost', durationMs: null },
      info: { isNew: true },
    });
  });

  it('a reload through the "Leave site?" dialog does not create a tab switch', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.emit('window', 'beforeunload');
    adapter.blur();
    adapter.advance(2_500);
    adapter.hide();
    adapter.advance(10);
    adapter.emit('window', 'pagehide', { persisted: false });
    expect(records).toEqual([]);
  });

  it('reports the wall-clock duration too when it disagrees with the monotonic one (sleep, clock change)', () => {
    const { adapter, proctor, finals } = setup();
    proctor.start();
    adapter.switchTabAway();
    adapter.advance(5_000, 600_000);
    adapter.switchTabBack();
    expect(finals()[0]).toMatchObject({ durationMs: 5_002, meta: { wallDurationMs: 605_002 } });
  });

  it('suspendAwayDetection() covers a focus loss the app expects', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    proctor.suspendAwayDetection(20_000);
    adapter.blur();
    adapter.advance(15_000);
    adapter.focus();
    expect(records).toEqual([]);
  });

  it('stop() ends an open episode and removes every listener and timer', () => {
    const { adapter, proctor, records, finals } = setup(ALL_ON);
    proctor.start();
    adapter.switchTabAway();
    adapter.advance(5_000);
    proctor.stop();
    expect(finals().find((event) => event.type === 'tab_switch')).toMatchObject({
      meta: { endedBy: 'stop' },
    });
    expect(adapter.listenerCount()).toBe(0);
    expect(adapter.timerCount()).toBe(0);
    expect(proctor.getState()).toMatchObject({ running: false, block: null });
    const before = records.length;
    adapter.switchTabBack();
    adapter.advance(10_000);
    expect(records).toHaveLength(before);
  });
});

describe('fullscreen', () => {
  const rules = { requireFullscreen: true };

  it('asks for fullscreen before the first entry, without recording anything', async () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    adapter.advance(5_000);
    expect(proctor.getState()).toMatchObject({
      fullscreen: false,
      needsFullscreen: true,
      everFullscreen: false,
      block: 'fullscreen',
    });
    expect(records).toEqual([]);
    expect(await proctor.requestFullscreen()).toBe(true);
    expect(proctor.getState()).toMatchObject({
      fullscreen: true,
      needsFullscreen: false,
      everFullscreen: true,
      block: null,
    });
  });

  it('exit: blocked at once, early record after the debounce, final record on re-entry', async () => {
    const { adapter, proctor, records, events } = setup(rules);
    proctor.start();
    await proctor.requestFullscreen();
    adapter.advance(10_000);
    adapter.setFullscreen(false);
    expect(proctor.getState()).toMatchObject({ block: 'fullscreen', everFullscreen: true });
    expect(records).toEqual([]);
    adapter.advance(D);
    expect(records[0]).toMatchObject({
      event: { type: 'fullscreen_exit', durationMs: null },
      info: { isNew: true, severity: 'violation', final: false },
    });
    adapter.advance(1_100);
    await proctor.requestFullscreen();
    expect(events()[1]).toMatchObject({
      id: events()[0]!.id,
      type: 'fullscreen_exit',
      durationMs: D + 1_100,
    });
    expect(proctor.getState().block).toBeNull();
  });

  it('fullscreen dropped by a reload (exit, then pagehide) is not recorded', async () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    await proctor.requestFullscreen();
    adapter.advance(10_000);
    adapter.setFullscreen(false);
    adapter.advance(15);
    adapter.emit('window', 'pagehide', { persisted: false });
    expect(records).toEqual([]);
  });

  it('requestFullscreen() resolves false when the browser refuses (no user gesture)', async () => {
    const { adapter, proctor } = setup(rules);
    adapter.fullscreenAllowed = false;
    proctor.start();
    expect(await proctor.requestFullscreen()).toBe(false);
    expect(proctor.getState().block).toBe('fullscreen');
  });

  it('locks the Escape key while in fullscreen, unless told not to or the rule is off', async () => {
    const locked = setup(rules);
    locked.proctor.start();
    await locked.proctor.requestFullscreen();
    expect(locked.adapter.lockedKeys).toEqual(['Escape']);
    locked.proctor.stop();
    expect(locked.adapter.lockedKeys).toBeNull();

    const off = setup(rules, { keyboardLock: 'off' });
    off.proctor.start();
    await off.proctor.requestFullscreen();
    expect(off.adapter.lockedKeys).toBeNull();

    const ruleOff = setup({ requireFullscreen: false });
    ruleOff.proctor.start();
    await ruleOff.proctor.requestFullscreen();
    expect(ruleOff.adapter.lockedKeys).toBeNull();
  });

  it('browser-level fullscreen (F11) does not satisfy the rule and is reported separately', () => {
    const { adapter, proctor } = setup(rules);
    adapter.browserFullscreen = true;
    proctor.start();
    expect(proctor.getState()).toMatchObject({ browserFullscreen: true, needsFullscreen: true });
  });

  it('leaving fullscreen and switching tabs while it is left is ONE event (one strike)', async () => {
    const { adapter, proctor, records, ids } = setup({ detectTabSwitch: true, requireFullscreen: true });
    proctor.start();
    await proctor.requestFullscreen();
    adapter.advance(10_000);
    adapter.setFullscreen(false);
    adapter.advance(GRACE + D);
    expect(records.map((record) => record.event.type)).toEqual(['fullscreen_exit']);

    adapter.switchTabAway();
    adapter.advance(D);
    // The early record is sent again with the extra detail; it is not a new event.
    expect(records[1]).toMatchObject({
      event: { type: 'fullscreen_exit', durationMs: null, meta: { also: 'tab_switch' } },
      info: { isNew: false, final: false },
    });
    adapter.advance(2_000);
    adapter.switchTabBack();
    expect(records.filter((record) => record.info.final)).toEqual([]);
    expect(proctor.getState()).toMatchObject({ away: false, block: 'fullscreen' });

    adapter.advance(1_000);
    await proctor.requestFullscreen();
    const final = records.at(-1)!;
    expect(final).toMatchObject({
      event: { type: 'fullscreen_exit', meta: { also: 'tab_switch' } },
      info: { isNew: false, final: true },
    });
    expect(final.event.durationMs).toBe(GRACE + D + 2 + D + 2_000 + 1_000);
    expect(ids().size).toBe(1);
    expect(records.filter((record) => record.info.isNew)).toHaveLength(1);
  });

  it('a tab switch that also drops fullscreen stays one event until fullscreen is back', async () => {
    const { adapter, proctor, records, ids } = setup({ detectTabSwitch: true, requireFullscreen: true });
    proctor.start();
    await proctor.requestFullscreen();
    adapter.advance(10_000);
    adapter.switchTabAway();
    adapter.setFullscreen(false);
    adapter.advance(3_000);
    adapter.switchTabBack();
    expect(records.filter((record) => record.info.final)).toEqual([]);
    adapter.advance(4_000);
    await proctor.requestFullscreen();
    expect(records.at(-1)).toMatchObject({
      event: { type: 'tab_switch', durationMs: 7_002, meta: { also: 'fullscreen_exit' } },
      info: { final: true },
    });
    expect(ids().size).toBe(1);

    // The next incident is a new event.
    adapter.advance(10_000);
    adapter.switchTabAway();
    adapter.advance(1_000);
    adapter.switchTabBack();
    expect(ids().size).toBe(2);
    expect(records.at(-1)!.event.meta).toBeNull();
  });
});

describe('extra displays', () => {
  const rules = { blockMultipleMonitors: true };

  it("says 'unsupported' when the browser has no screen.isExtended, and does not block", () => {
    const { adapter, proctor, records } = setup(rules);
    adapter.extended = undefined;
    proctor.start();
    adapter.advance(10_000);
    expect(proctor.getState()).toMatchObject({ multipleMonitors: 'unsupported', block: null });
    expect(records).toEqual([]);
  });

  it('a display that is connected and removed: blocked meanwhile, one episode with its duration', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    adapter.setExtended(true);
    expect(proctor.getState()).toMatchObject({ multipleMonitors: true, block: 'multiple_monitors' });
    expect(records[0]).toMatchObject({
      event: { type: 'multiple_monitors', durationMs: null },
      info: { isNew: true, severity: 'violation', final: false },
    });
    adapter.advance(4_000);
    adapter.setExtended(false);
    expect(records[1]).toMatchObject({
      event: { id: records[0]!.event.id, type: 'multiple_monitors', durationMs: 4_000 },
      info: { isNew: false, final: true },
    });
    expect(proctor.getState().block).toBeNull();
  });

  it('the poll notices an extended desktop without a change event', () => {
    const { adapter, proctor, events } = setup(rules);
    proctor.start();
    adapter.extended = true;
    adapter.advance(PROCTOR_TUNING.monitorPollMs - 1);
    expect(events()).toEqual([]);
    adapter.advance(1);
    expect(events()[0]).toMatchObject({ type: 'multiple_monitors' });
  });

  it('never hides the test for a display that is not on record yet', () => {
    const { adapter, proctor, events, states } = setup(rules);
    proctor.start();
    adapter.extended = true;
    // Something else publishes the state before the poll has looked at the screen.
    adapter.blur();
    adapter.focus();
    expect(proctor.getState()).toMatchObject({ multipleMonitors: true, block: null });
    expect(states.some((state) => state.block === 'multiple_monitors')).toBe(false);
    adapter.advance(PROCTOR_TUNING.monitorPollMs);
    expect(proctor.getState().block).toBe('multiple_monitors');
    expect(events().map((event) => event.type)).toEqual(['multiple_monitors']);
  });

  it('a display that is already connected at the start is recorded at once', () => {
    const { adapter, proctor, events } = setup(rules);
    adapter.extended = true;
    proctor.start();
    expect(events()[0]).toMatchObject({ type: 'multiple_monitors', durationMs: null });
    expect(proctor.getState().block).toBe('multiple_monitors');
  });

  it('is always an event of its own, also while the candidate is away', () => {
    const { adapter, proctor, records, ids } = setup({ ...rules, detectTabSwitch: true });
    proctor.start();
    adapter.blur();
    adapter.advance(1_000);
    adapter.setExtended(true);
    adapter.advance(1_000);
    adapter.setExtended(false);
    adapter.focus();
    expect(ids().size).toBe(2);
    expect(
      records.filter((record) => record.info.final).map((record) => [record.event.type, record.event.meta]),
    ).toEqual([
      ['multiple_monitors', null],
      ['focus_lost', null],
    ]);
  });

  it('takes priority over the fullscreen overlay', () => {
    const { adapter, proctor } = setup({ ...rules, requireFullscreen: true });
    adapter.extended = true;
    proctor.start();
    expect(proctor.getState().block).toBe('multiple_monitors');
    adapter.setExtended(false);
    expect(proctor.getState().block).toBe('fullscreen');
  });
});

describe('internal clipboard', () => {
  const rules = { blockCopyPaste: true };

  it('copy inside a field stays in memory; only the notice and the marker reach the system clipboard', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    const event = adapter.emit('document', 'copy', { field: new FakeField('print(secret)', 6, 12) });
    expect(event.defaultPrevented).toBe(true);
    expect(proctor.clipboard.text).toBe('secret');
    expect(event.written).toEqual({ marker: proctor.clipboard.marker, notice: CLIPBOARD_NOTICE });
    expect(records).toEqual([]);
  });

  it('cut removes the selection and keeps it in memory', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    const field = new FakeField('abcdef', 2, 4);
    adapter.emit('document', 'cut', { field });
    expect(field.value).toBe('abef');
    expect(proctor.clipboard.text).toBe('cd');
    expect(records).toEqual([]);
  });

  it('paste inserts the in-memory text while the system clipboard still holds our marker', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    adapter.emit('document', 'copy', { field: new FakeField('hello world', 0, 5) });
    const target = new FakeField('>>', 2, 2);
    const event = adapter.emit('document', 'paste', {
      field: target,
      payload: { text: CLIPBOARD_NOTICE, marker: proctor.clipboard.marker, types: ['text/plain'], files: 0 },
    });
    expect(event.defaultPrevented).toBe(true);
    expect(target.value).toBe('>>hello');
    expect(records).toEqual([]);
  });

  it('a paste of anything else is blocked and recorded with its length, never its content', () => {
    const { adapter, proctor, records } = setup(rules, { currentQuestionId: () => 7 });
    proctor.start();
    adapter.emit('document', 'copy', { field: new FakeField('mine', 0, 4) });
    const target = new FakeField('', 0, 0);
    const event = adapter.emit('document', 'paste', {
      field: target,
      payload: external('x'.repeat(1_234), ['text/plain', 'text/html']),
    });
    expect(event.defaultPrevented).toBe(true);
    expect(target.value).toBe('');
    expect(records).toHaveLength(1);
    expect(records[0]!.event).toMatchObject({
      type: 'paste_blocked',
      durationMs: null,
      questionId: 7,
      meta: { length: 1_234, types: 'text/plain,text/html', files: 0 },
    });
    expect(records[0]!.info).toEqual({ isNew: true, severity: 'warning', final: true });
    expect(JSON.stringify(records[0])).not.toContain('xxxx');
  });

  it('the notice text alone identifies our own copy when a clipboard manager dropped the custom format', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    adapter.emit('document', 'copy', { field: new FakeField('abc', 0, 3) });
    const target = new FakeField('', 0, 0);
    adapter.emit('document', 'paste', { field: target, payload: external(CLIPBOARD_NOTICE) });
    expect(target.value).toBe('abc');
    expect(records).toEqual([]);
  });

  it('an empty clipboard is not recorded', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    adapter.emit('document', 'paste', { field: new FakeField(), payload: external('', []) });
    expect(records).toEqual([]);
  });

  it('copying or cutting page content (the question) is blocked and recorded, and stays out of the clipboard', () => {
    const { adapter, proctor, records, events } = setup(rules);
    proctor.start();
    adapter.pageSelection = 'Write a function two_sum';
    const copy = adapter.emit('document', 'copy', { field: null });
    expect(copy.defaultPrevented).toBe(true);
    expect(copy.written).toBeUndefined();
    expect(proctor.clipboard.has()).toBe(false);
    expect(records[0]).toMatchObject({
      event: { type: 'copy_blocked', meta: { length: 24, source: 'page' } },
      info: { severity: 'warning' },
    });
    expect(adapter.emit('document', 'cut', { field: null }).defaultPrevented).toBe(true);
    expect(events()[1]).toMatchObject({ type: 'cut_blocked', meta: { length: 24 } });
  });

  it('leaves events inside a self-managed editor (the CodeMirror extension) alone', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    for (const type of ['copy', 'cut', 'paste', 'drop', 'dragstart', 'dragover']) {
      const event = adapter.emit('document', type, { selfManaged: true, payload: external('external') });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(records).toEqual([]);
  });

  it('a drop is blocked and recorded; dragging out is cancelled', () => {
    const { adapter, proctor, records } = setup(rules);
    proctor.start();
    expect(adapter.emit('document', 'dragstart').defaultPrevented).toBe(true);
    expect(adapter.emit('document', 'dragover').defaultPrevented).toBe(true);
    const event = adapter.emit('document', 'drop', { payload: external('dragged text') });
    expect(event.defaultPrevented).toBe(true);
    expect(records[0]).toMatchObject({
      event: { type: 'drop_blocked', meta: { length: 12 } },
      info: { severity: 'warning' },
    });
  });

  it('report() records what an editor integration blocked', () => {
    const { proctor, events } = setup(rules);
    proctor.start();
    proctor.report('paste_blocked', { length: 52, target: 'code_editor' });
    proctor.report('paste_blocked', { length: 53, target: 'code_editor' });
    expect(events().map((event) => event.meta)).toEqual([
      { length: 52, target: 'code_editor' },
      { length: 53, target: 'code_editor' },
    ]);
  });
});

describe('context menu and shortcuts', () => {
  it('the context menu is cancelled and recorded as info; repeats are throttled', () => {
    const { adapter, proctor, records } = setup({ blockCopyPaste: true });
    proctor.start();
    for (let i = 0; i < 5; i += 1)
      expect(adapter.emit('document', 'contextmenu').defaultPrevented).toBe(true);
    expect(records).toHaveLength(1);
    adapter.advance(1_500);
    adapter.emit('document', 'contextmenu');
    expect(records[1]).toMatchObject({
      event: { type: 'context_menu_blocked', meta: { suppressedRepeats: 4 } },
      info: { severity: 'info' },
    });
  });

  it('cancels the listed browser shortcuts and leaves ordinary keys alone', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    expect(adapter.key('p', { code: 'KeyP', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(adapter.key('F12', { code: 'F12' }).defaultPrevented).toBe(true);
    expect(adapter.key('I', { code: 'KeyI', ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(adapter.key('F5', { code: 'F5' }).defaultPrevented).toBe(true);
    expect(adapter.key('a', { code: 'KeyA' }).defaultPrevented).toBe(false);
    // Copy, undo and select-all are not browser shortcuts: the clipboard rule deals with copying.
    expect(adapter.key('c', { code: 'KeyC', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('z', { code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('Escape', { code: 'Escape' }).defaultPrevented).toBe(false);
    expect(records.map((record) => record.event.meta)).toEqual([
      { combo: 'Mod+P', prevented: true },
      { combo: 'F12', prevented: true },
      { combo: 'Mod+Shift+I', prevented: true },
      { combo: 'F5', prevented: true },
    ]);
    expect(
      records.every((record) => record.event.type === 'shortcut_blocked' && record.info.severity === 'info'),
    ).toBe(true);
  });

  it('a held key is cancelled every time and recorded once', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.key('r', { code: 'KeyR', ctrlKey: true });
    for (let i = 0; i < 20; i += 1) {
      adapter.advance(100);
      expect(adapter.key('r', { code: 'KeyR', ctrlKey: true, repeat: true }).defaultPrevented).toBe(true);
    }
    expect(records).toHaveLength(1);
  });

  it('does not touch a key the app handled itself (the code editor keymap)', () => {
    const { adapter, proctor, records } = setup();
    proctor.start();
    adapter.key('f', { code: 'KeyF', ctrlKey: true, defaultPrevented: true });
    expect(records).toEqual([]);
  });

  it('macOS: Cmd is the modifier; Ctrl+F, Ctrl+P (caret keys) and Option+Arrow (word move) keep working', () => {
    const adapter = new FakeAdapter().withoutLocks();
    adapter.mac = true;
    const { proctor, events } = setup({}, {}, adapter);
    proctor.start();
    expect(adapter.key('f', { code: 'KeyF', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('p', { code: 'KeyP', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('t', { code: 'KeyT', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('ArrowLeft', { code: 'ArrowLeft', altKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('p', { code: 'KeyP', metaKey: true }).defaultPrevented).toBe(true);
    expect(adapter.key('i', { code: 'KeyI', metaKey: true, altKey: true }).defaultPrevented).toBe(true);
    expect(adapter.key('t', { code: 'KeyT', metaKey: true }).defaultPrevented).toBe(true);
    expect(adapter.key('Tab', { code: 'Tab', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(events().map((event) => event.meta?.combo)).toEqual(['Mod+P', 'Mod+Alt+I', 'Mod+T', 'Ctrl+Tab']);
  });

  it('tab and window shortcuts, which reach the page only in fullscreen, are cancelled when they arrive', () => {
    const { adapter, proctor, events } = setup();
    proctor.start();
    const pressed: Array<[string, string, Record<string, boolean>]> = [
      ['t', 'KeyT', { ctrlKey: true }],
      ['n', 'KeyN', { ctrlKey: true }],
      ['N', 'KeyN', { ctrlKey: true, shiftKey: true }],
      ['w', 'KeyW', { ctrlKey: true }],
      ['W', 'KeyW', { ctrlKey: true, shiftKey: true }],
      ['F4', 'F4', { ctrlKey: true }],
      ['Tab', 'Tab', { ctrlKey: true }],
      ['Tab', 'Tab', { ctrlKey: true, shiftKey: true }],
      ['PageDown', 'PageDown', { ctrlKey: true }],
      ['1', 'Digit1', { ctrlKey: true }],
      ['9', 'Digit9', { ctrlKey: true }],
      ['ArrowLeft', 'ArrowLeft', { altKey: true }],
    ];
    for (const [key, code, modifiers] of pressed) {
      expect(adapter.key(key, { code, ...modifiers }).defaultPrevented).toBe(true);
    }
    expect(events().map((event) => event.meta?.combo)).toEqual([
      'Mod+T',
      'Mod+N',
      'Mod+Shift+N',
      'Mod+W',
      'Mod+Shift+W',
      'Mod+F4',
      'Mod+Tab',
      'Mod+Shift+Tab',
      'Mod+PageDown',
      'Mod+1',
      'Mod+9',
      'Alt+ArrowLeft',
    ]);
    // AltGr on Windows is Ctrl+Alt: AltGr+7 types { on a German keyboard and must stay untouched. So must Tab.
    expect(adapter.key('{', { code: 'Digit7', ctrlKey: true, altKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('@', { code: 'KeyQ', ctrlKey: true, altKey: true }).defaultPrevented).toBe(false);
    expect(adapter.key('Tab', { code: 'Tab' }).defaultPrevented).toBe(false);
    expect(adapter.key('Tab', { code: 'Tab', shiftKey: true }).defaultPrevented).toBe(false);
  });

  it('PrintScreen is recorded on keyup as not prevented', () => {
    const { adapter, proctor, events } = setup();
    proctor.start();
    adapter.emit('window', 'keyup', { key: 'PrintScreen', code: 'PrintScreen' });
    expect(events()[0]).toMatchObject({
      type: 'shortcut_blocked',
      meta: { combo: 'PrintScreen', prevented: false },
    });
  });

  it('printing and PrintScreen are print attempts where copying is blocked', () => {
    const { adapter, proctor, records } = setup({ blockCopyPaste: true });
    proctor.start();
    expect(adapter.key('p', { code: 'KeyP', ctrlKey: true }).defaultPrevented).toBe(true);
    adapter.emit('window', 'keyup', { key: 'PrintScreen', code: 'PrintScreen' });
    // Another blocked shortcut stays a note.
    adapter.key('s', { code: 'KeyS', ctrlKey: true });
    expect(records.map(({ event, info }) => [event.type, event.meta?.combo, info.severity])).toEqual([
      ['print_attempt', 'Mod+P', 'warning'],
      ['print_attempt', 'PrintScreen', 'warning'],
      ['shortcut_blocked', 'Mod+S', PROCTOR_EVENTS.shortcut_blocked.severity],
    ]);
  });

  it('comboOf goes by the physical key for letters and keeps the other modifier distinct', () => {
    const base = { preventDefault() {}, stopPropagation() {} };
    expect(comboOf({ ...base, key: 'π', code: 'KeyP', ctrlKey: true }, false)).toBe('Mod+P');
    expect(comboOf({ ...base, key: 'p', code: 'KeyP', metaKey: true }, false)).toBe('Meta+P');
    expect(comboOf({ ...base, key: 'p', code: 'KeyP', metaKey: true }, true)).toBe('Mod+P');
    expect(comboOf({ ...base, key: 'Control', code: 'ControlLeft', ctrlKey: true }, false)).toBe('');
  });

  it('the shortcut list has no duplicates', () => {
    expect(new Set(BLOCKED_SHORTCUTS.map((rule) => `${rule.combo}|${rule.platform ?? ''}`)).size).toBe(
      BLOCKED_SHORTCUTS.length,
    );
  });
});

describe('second tab (Web Locks and BroadcastChannel)', () => {
  it('the second tab is blocked, the first records second_tab, and the second takes over when the first closes', async () => {
    const profile = new FakeBrowserProfile();
    const a = setup({ detectTabSwitch: true }, { attemptKey: '11' }, new FakeAdapter(profile));
    const b = setup({ detectTabSwitch: true }, { attemptKey: '11' }, new FakeAdapter(profile));
    a.proctor.start();
    expect(a.proctor.getState().role).toBe('unknown');
    await flushPromises();
    expect(a.proctor.getState()).toMatchObject({ role: 'primary', block: null });

    b.proctor.start();
    await flushPromises();
    expect(b.proctor.getState()).toMatchObject({ role: 'secondary', block: 'second_tab' });
    expect(a.records).toHaveLength(1);
    expect(a.records[0]).toMatchObject({
      event: { type: 'second_tab', meta: { via: 'web_locks' } },
      info: { severity: 'warning', isNew: true },
    });
    expect(a.proctor.getState().block).toBeNull();

    // The blocked tab watches nothing.
    b.adapter.blur();
    b.adapter.advance(5_000);
    b.adapter.focus();
    expect(b.records).toEqual([]);

    a.proctor.stop();
    await flushPromises();
    expect(b.proctor.getState()).toMatchObject({ role: 'primary', block: null });
    b.adapter.blur();
    b.adapter.advance(1_500);
    expect(b.events()[0]).toMatchObject({ type: 'focus_lost' });
  });

  it('a different attempt in the same browser is not affected', async () => {
    const profile = new FakeBrowserProfile();
    const a = setup({}, { attemptKey: '11' }, new FakeAdapter(profile));
    const b = setup({}, { attemptKey: '22' }, new FakeAdapter(profile));
    a.proctor.start();
    b.proctor.start();
    await flushPromises();
    expect(a.proctor.getState().role).toBe('primary');
    expect(b.proctor.getState().role).toBe('primary');
    expect(a.records).toEqual([]);
  });

  it('a failing Web Locks API does not lock the candidate out', async () => {
    const adapter = new FakeAdapter();
    adapter.acquireExclusive = () => Promise.reject(new Error('SecurityError'));
    const { proctor, events } = setup({ detectTabSwitch: true }, {}, adapter);
    proctor.start();
    await flushPromises();
    expect(proctor.getState().role).toBe('primary');
    adapter.blur();
    adapter.advance(1_000);
    expect(events()[0]).toMatchObject({ type: 'focus_lost' });
  });

  it('stop() before the lock answers leaves nothing behind', async () => {
    const profile = new FakeBrowserProfile();
    const adapter = new FakeAdapter(profile);
    const { proctor } = setup({ detectTabSwitch: true }, { attemptKey: '11' }, adapter);
    proctor.start();
    proctor.stop();
    await flushPromises();
    expect(profile.locks.size).toBe(0);
    expect(adapter.listenerCount()).toBe(0);
    expect(proctor.getState().running).toBe(false);
  });
});

describe('page lifecycle', () => {
  it('records page_reload for a reload, for back/forward and for a resumed attempt, not for a first load', () => {
    const cases: Array<[string | undefined, boolean, unknown]> = [
      ['navigate', false, null],
      ['reload', false, { navType: 'reload', resumed: false }],
      ['back_forward', false, { navType: 'back_forward', resumed: false }],
      ['navigate', true, { navType: 'navigate', resumed: true }],
      [undefined, true, { navType: 'unknown', resumed: true }],
    ];
    for (const [navType, resumed, meta] of cases) {
      const adapter = new FakeAdapter().withoutLocks();
      adapter.navType = navType;
      const { proctor, records } = setup({}, { resumed }, adapter);
      proctor.start();
      if (meta === null) {
        expect(records).toEqual([]);
      } else {
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({
          event: { type: 'page_reload', meta },
          info: { severity: 'warning' },
        });
      }
    }
  });

  it('records the reload once, even when the proctor is stopped and started again', () => {
    const adapter = new FakeAdapter().withoutLocks();
    adapter.navType = 'reload';
    const { proctor, records } = setup({}, {}, adapter);
    proctor.start();
    proctor.stop();
    proctor.start();
    expect(records).toHaveLength(1);
  });

  it('a tab that was frozen in the background is judged when it resumes', () => {
    const { adapter, proctor, finals } = setup();
    proctor.start();
    adapter.switchTabAway();
    adapter.jump(120_000);
    adapter.emit('document', 'resume');
    adapter.switchTabBack();
    expect(finals()).toHaveLength(1);
    expect(finals()[0]).toMatchObject({ type: 'tab_switch', durationMs: 120_002 });
  });

  it('events are plain data that survive JSON', () => {
    const { adapter, proctor, events } = setup(ALL_ON);
    proctor.start();
    adapter.switchTabAway();
    adapter.advance(1_000);
    adapter.switchTabBack();
    adapter.emit('document', 'paste', { payload: external('abc') });
    expect(JSON.parse(JSON.stringify(events()))).toEqual(events());
    expect(events().every((event) => event.id.length >= 8 && event.id.length <= 64)).toBe(true);
  });
});

describe('rules that are switched off', () => {
  function provokeEverything(adapter: FakeAdapter) {
    const prevented: Record<string, boolean> = {};
    adapter.setFullscreen(true);
    adapter.advance(5_000);
    adapter.switchTabAway();
    adapter.advance(3_000);
    adapter.switchTabBack();
    adapter.blur();
    adapter.advance(3_000);
    adapter.focus();
    adapter.setFullscreen(false);
    adapter.advance(3_000);
    adapter.setExtended(true);
    adapter.advance(4_000);
    adapter.setExtended(false);
    adapter.pageSelection = 'question text';
    const field = new FakeField('answer', 0, 6);
    prevented.copy = adapter.emit('document', 'copy', { field: null }).defaultPrevented;
    prevented.cut = adapter.emit('document', 'cut', { field }).defaultPrevented;
    prevented.paste = adapter.emit('document', 'paste', {
      field,
      payload: external('outside'),
    }).defaultPrevented;
    prevented.dragstart = adapter.emit('document', 'dragstart').defaultPrevented;
    prevented.dragover = adapter.emit('document', 'dragover').defaultPrevented;
    prevented.drop = adapter.emit('document', 'drop', { payload: external('dropped') }).defaultPrevented;
    prevented.contextmenu = adapter.emit('document', 'contextmenu').defaultPrevented;
    return { prevented, field };
  }

  it('with every rule off nothing is recorded, nothing is blocked and nothing is cancelled', () => {
    const { adapter, proctor, records, states } = setup(ALL_OFF);
    proctor.start();
    const { prevented, field } = provokeEverything(adapter);
    expect(records).toEqual([]);
    expect(Object.values(prevented)).toEqual(new Array(7).fill(false));
    expect(field.value).toBe('answer');
    expect(proctor.clipboard.has()).toBe(false);
    expect(states.every((state) => state.block === null && !state.needsFullscreen && !state.away)).toBe(true);
    expect(adapter.lockedKeys).toBeNull();
    proctor.report('paste_blocked', { length: 3 });
    proctor.report('drop_blocked', { length: 3 });
    expect(records).toEqual([]);
  });

  it('with every rule on the same actions are all recorded', () => {
    const { adapter, proctor, events } = setup(ALL_ON);
    proctor.start();
    const { prevented } = provokeEverything(adapter);
    adapter.key('p', { code: 'KeyP', ctrlKey: true });
    expect(Object.values(prevented)).toEqual(new Array(7).fill(true));
    const types = new Set(events().map((event) => event.type));
    for (const type of Object.keys(EVENT_RULE) as ProctorEventType[]) {
      if (type === 'cut_blocked') continue; // the cut above was inside a field, which is allowed
      expect(types, type).toContain(type);
    }
  });

  const rules = ['detectTabSwitch', 'requireFullscreen', 'blockMultipleMonitors', 'blockCopyPaste'] as const;
  it.each(rules)('%s off: its events are missing, the other rules still work', (rule) => {
    const { adapter, proctor, events, states } = setup({ ...ALL_ON, [rule]: false });
    proctor.start();
    const { prevented } = provokeEverything(adapter);
    adapter.key('p', { code: 'KeyP', ctrlKey: true });
    const seen = new Set(events().map((event) => event.type));
    for (const [type, owner] of Object.entries(EVENT_RULE) as Array<[ProctorEventType, string]>) {
      if (owner === rule) expect(seen, type).not.toContain(type);
    }
    const other = rules.filter((name) => name !== rule);
    for (const [type, owner] of Object.entries(EVENT_RULE) as Array<[ProctorEventType, string]>) {
      if (type === 'cut_blocked' || !other.includes(owner as (typeof rules)[number])) continue;
      expect(seen, type).toContain(type);
    }
    const blocks = new Set(states.map((state) => state.block));
    expect(blocks.has('fullscreen')).toBe(rule !== 'requireFullscreen');
    expect(blocks.has('multiple_monitors')).toBe(rule !== 'blockMultipleMonitors');
    expect(prevented.paste).toBe(rule !== 'blockCopyPaste');
    expect(prevented.contextmenu).toBe(rule !== 'blockCopyPaste');
  });

  it('events without a rule (shortcuts, reload, second tab) do not depend on the settings', () => {
    const adapter = new FakeAdapter().withoutLocks();
    adapter.navType = 'reload';
    const { proctor, events } = setup(ALL_OFF, {}, adapter);
    proctor.start();
    expect(adapter.key('p', { code: 'KeyP', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(events().map((event) => event.type)).toEqual(['page_reload', 'shortcut_blocked']);
    expect(proctor.isEnabled('second_tab')).toBe(true);
    expect(proctor.isEnabled('paste_blocked')).toBe(false);
  });

  it('only produces client event types of the shared taxonomy', () => {
    const adapter = new FakeAdapter().withoutLocks();
    adapter.navType = 'reload';
    const { proctor, records } = setup(ALL_ON, {}, adapter);
    proctor.start();
    provokeEverything(adapter);
    adapter.key('p', { code: 'KeyP', ctrlKey: true });
    expect(records.length).toBeGreaterThan(10);
    for (const { event, info } of records) {
      expect(CLIENT_EVENT_TYPES).toContain(event.type);
      expect(info.severity).toBe(PROCTOR_EVENTS[event.type].severity);
      expect(JSON.stringify(event.meta ?? {}).length).toBeLessThan(500);
    }
  });
});

describe('offline and stalled page (information only)', () => {
  it('records one offline episode with its duration, whatever the rules are', () => {
    const { adapter, proctor, records } = setup(ALL_OFF);
    proctor.start();
    adapter.advance(5_000);
    adapter.setOnline(false);
    adapter.advance(42_000);
    adapter.setOnline(true);
    expect(
      records.map(({ event, info }) => [event.type, event.durationMs, info.final, info.severity]),
    ).toEqual([
      ['network_offline', null, false, 'info'],
      ['network_offline', 42_000, true, 'info'],
    ]);
    expect(records[0]!.event.id).toBe(records[1]!.event.id);
  });

  it('closes an open offline episode when the test stops', () => {
    const { adapter, proctor, finals } = setup(ALL_OFF);
    proctor.start();
    adapter.setOnline(false);
    adapter.advance(3_000);
    proctor.stop();
    expect(finals().map((event) => [event.type, event.durationMs])).toEqual([['network_offline', 3_000]]);
  });

  it('reports a visible page that did not run for a while, once, with the length of the gap', () => {
    const { adapter, proctor, records } = setup(ALL_OFF);
    proctor.start();
    adapter.advance(10_000);
    expect(records).toEqual([]);
    const before = adapter.wallNow();
    // The laptop sleeps for five minutes: no timer runs, then the page continues.
    adapter.jump(300_000);
    adapter.advance(PROCTOR_TUNING.stallPollMs);
    expect(records).toHaveLength(1);
    const { event, info } = records[0]!;
    expect(event.type).toBe('page_stalled');
    expect(info).toMatchObject({ final: true, severity: 'info' });
    expect(event.durationMs).toBeGreaterThanOrEqual(300_000);
    expect(event.durationMs).toBeLessThanOrEqual(300_000 + 2 * PROCTOR_TUNING.stallPollMs);
    expect(Math.abs(event.clientTime - before)).toBeLessThanOrEqual(PROCTOR_TUNING.stallPollMs);
    adapter.advance(60_000);
    expect(records).toHaveLength(1);
  });

  it('does not call a hidden page stalled: browsers slow its timers down', () => {
    const { adapter, proctor, events } = setup(ALL_OFF);
    proctor.start();
    adapter.advance(10_000);
    adapter.hide();
    adapter.jump(120_000);
    adapter.show();
    adapter.advance(10_000);
    expect(events().map((event) => event.type)).not.toContain('page_stalled');
    // Short hiccups of a busy page are not stalls either.
    adapter.jump(PROCTOR_TUNING.stallMinMs - PROCTOR_TUNING.stallPollMs - 1);
    adapter.advance(10_000);
    expect(events().map((event) => event.type)).not.toContain('page_stalled');
  });
});
