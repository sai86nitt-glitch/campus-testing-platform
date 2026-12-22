/**
 * The proctor: a framework-free state machine that watches what a browser can observe during a test and
 * turns it into the client events of shared/proctor.ts.
 *
 * - Every browser global is reached through the ProctorAdapter, so this file runs in unit tests without a DOM.
 * - An episode (leaving the test, leaving fullscreen, an extra display) is delivered twice under one id: when
 *   it is confirmed (durationMs null) and when it ends. The server upserts on the id, so "left and never came
 *   back" is on record as well.
 * - A rule that is switched off for the test is neither watched nor enforced: no listener, no blocking, no
 *   event (shared/proctor.ts isEventEnabled decides).
 */
import {
  AWAY_TYPES,
  PROCTOR_TUNING,
  eventDef,
  isEventEnabled,
  type ProctorEventType,
} from '../../../../../../shared/proctor';
import type { ProctorEventInput } from '../../../../../../shared/types';
import { CLIPBOARD_NOTICE, InternalClipboard } from './clipboard';
import { blockedCombos, comboOf } from './shortcuts';
import type {
  AdapterEvent,
  EventTargetName,
  ExclusiveHandle,
  MetaValue,
  Proctor,
  ProctorAdapter,
  ProctorBlock,
  ProctorChannel,
  ProctorOptions,
  ProctorState,
} from './types';

/** Timings that shared/proctor.ts does not define. Each one was tuned against real Chromium behaviour. */
export const PROCTOR_INTERNALS = {
  /** After a fullscreen transition the window briefly loses focus; a blur-only episode is not judged before. */
  fullscreenGraceMs: 1_500,
  /** Safety net: focus, fullscreen and role are re-read this often in case an event was not delivered. */
  watchdogMs: 1_000,
  /** The same low-severity event (same key, same shortcut) is recorded at most once in this period. */
  repeatThrottleMs: 1_000,
  /** A focus loss that starts within this time after `beforeunload` is the "Leave site?" dialog. */
  unloadPromptWindowMs: 500,
  /** ...and is ignored unless the dialog stays open longer than this. */
  unloadPromptMaxMs: 10_000,
  /** Wall-clock and monotonic durations that differ by more than this are both reported (sleep, clock change). */
  clockMismatchMs: 2_000,
} as const;

/** The schema's upper bound for durationMs. */
const MAX_DURATION_MS = 24 * 3_600_000;
const MAX_META_TEXT = 120;

interface Episode {
  id: string;
  type: ProctorEventType;
  startMono: number;
  startWall: number;
  confirmed: boolean;
  questionId: number | null;
  meta: Record<string, MetaValue>;
  incident: Incident | null;
}

interface AwayEpisode extends Episode {
  /** Monotonic time at which the page most recently became hidden; null while visible. */
  hiddenSince: number | null;
  /** Hidden time already completed in this episode. */
  hiddenMs: number;
  everHidden: boolean;
  timer: unknown;
  /** Set when the episode began inside a grace window (fullscreen transition, suspendAwayDetection). */
  graceUntil: number;
  /** The episode began right after `beforeunload`: the "Leave site?" dialog probably took the focus. */
  afterUnloadPrompt: boolean;
}

/**
 * One stored event. Episodes of the away family (shared AWAY_TYPES) that overlap are one incident: the server
 * counts every violation event it stores, and leaving fullscreen by switching to another window is one act,
 * not two.
 */
interface Incident {
  first: Episode;
  open: Set<Episode>;
  joined: Episode[];
  emitted: boolean;
}

const isAwayFamily = (type: ProctorEventType) => AWAY_TYPES.includes(type);

export function createProctor(options: ProctorOptions, adapter: ProctorAdapter): Proctor {
  const { proctoring } = options;
  const debounceMs = PROCTOR_TUNING.awayDebounceMs;
  const tuning = PROCTOR_INTERNALS;
  const isEnabled = (type: ProctorEventType) => isEventEnabled(type, proctoring);

  const watchLeave = isEnabled('tab_switch') || isEnabled('focus_lost');
  const requireFullscreen = isEnabled('fullscreen_exit');
  const watchMonitors = isEnabled('multiple_monitors');
  const lockEscape = requireFullscreen && (options.keyboardLock ?? 'escape') === 'escape';

  /** Printing takes the paper out of the test: a violation where copying is blocked, otherwise a note. */
  const printType: ProctorEventType = isEnabled('print_attempt') ? 'print_attempt' : 'shortcut_blocked';
  let offlineEpisode: Episode | null = null;
  let lastTickWall = 0;
  let lastTickMono = 0;
  let hiddenSinceTick = false;

  const clipboard = new InternalClipboard(adapter.uuid());
  const isMac = adapter.isMac();
  const shortcuts = blockedCombos(isMac);
  const lockName = `ctp-attempt:${options.attemptKey}`;

  let running = false;
  let role: ProctorState['role'] = 'unknown';
  let state: ProctorState | null = null;

  let unsubscribers: Array<() => void> = [];
  let intervals: unknown[] = [];
  let detectorsAttached = false;
  let reloadReported = false;
  /** Invalidates promise continuations and timers that outlive stop(). */
  let generation = 0;

  let away: AwayEpisode | null = null;
  let fullscreenEpisode: Episode | null = null;
  let monitorEpisode: Episode | null = null;
  let awayIncident: Incident | null = null;

  let wasFullscreen = false;
  let everFullscreen = false;
  /** Monotonic time until which blur-only episodes are not confirmed. */
  let graceUntil = 0;
  let lastBeforeUnload = -Infinity;
  const lastEmitted = new Map<string, number>();
  const suppressed = new Map<string, number>();
  let lockHandle: ExclusiveHandle | null = null;
  let channel: ProctorChannel | null = null;

  // ───────────────────────────── state ─────────────────────────────

  function computeState(): ProctorState {
    const fullscreen = adapter.isFullscreen();
    const extended = adapter.screenIsExtended();
    const multipleMonitors: ProctorState['multipleMonitors'] =
      extended === undefined ? 'unsupported' : extended;
    const needsFullscreen = running && role !== 'secondary' && requireFullscreen && !fullscreen;
    let block: ProctorBlock | null = null;
    if (running) {
      if (role === 'secondary') block = 'second_tab';
      // From the recorded episode, not from the screen itself: the test is never hidden for something
      // the organisers will not find in the report.
      else if (monitorEpisode !== null) block = 'multiple_monitors';
      else if (needsFullscreen) block = 'fullscreen';
    }
    const awayConfirmed = away !== null && away.confirmed;
    return {
      running,
      role,
      away: awayConfirmed,
      awayKind: awayConfirmed && away ? (away.type as 'tab_switch' | 'focus_lost') : null,
      fullscreen,
      needsFullscreen,
      everFullscreen,
      browserFullscreen: !fullscreen && adapter.isBrowserFullscreen(),
      multipleMonitors,
      block,
    };
  }

  function sameState(a: ProctorState, b: ProctorState): boolean {
    return (Object.keys(a) as Array<keyof ProctorState>).every((key) => a[key] === b[key]);
  }

  /** Recomputes the state and notifies when a field changed. */
  function publishState(): void {
    const next = computeState();
    if (state && sameState(state, next)) return;
    state = next;
    try {
      options.onStateChange?.(next);
    } catch {
      // A failing consumer must not stop detection.
    }
  }

  function getState(): ProctorState {
    const next = computeState();
    if (!state || !sameState(state, next)) state = next;
    return state;
  }

  // ───────────────────────────── emission ─────────────────────────────

  function deliver(event: ProctorEventInput, isNew: boolean, final: boolean): void {
    if (!isEnabled(event.type)) return;
    try {
      options.onEvent(event, { isNew, severity: eventDef(event.type).severity, final });
    } catch {
      // A failing consumer must not stop detection.
    }
  }

  function questionId(): number | null {
    return options.currentQuestionId?.() ?? null;
  }

  /** An event without a duration. `throttleKey` suppresses quick repeats of low-severity noise. */
  function emitInstant(
    type: ProctorEventType,
    meta: Record<string, MetaValue> = {},
    throttleKey?: string,
  ): void {
    if (!running || !isEnabled(type)) return;
    if (throttleKey !== undefined) {
      const key = `${type}|${throttleKey}`;
      const now = adapter.now();
      const last = lastEmitted.get(key);
      if (last !== undefined && now - last < tuning.repeatThrottleMs) {
        suppressed.set(key, (suppressed.get(key) ?? 0) + 1);
        return;
      }
      lastEmitted.set(key, now);
      const repeats = suppressed.get(key);
      if (repeats) {
        meta = { ...meta, suppressedRepeats: repeats };
        suppressed.delete(key);
      }
    }
    const event: ProctorEventInput = {
      id: adapter.uuid(),
      type,
      clientTime: adapter.wallNow(),
      durationMs: null,
      questionId: questionId(),
      meta: Object.keys(meta).length > 0 ? meta : null,
    };
    deliver(event, true, true);
  }

  function newEpisode(type: ProctorEventType): Episode {
    return {
      id: adapter.uuid(),
      type,
      startMono: adapter.now(),
      startWall: adapter.wallNow(),
      confirmed: false,
      questionId: questionId(),
      meta: {},
      incident: null,
    };
  }

  function emitIncident(incident: Incident, final: boolean, endedBy?: string): void {
    const { first } = incident;
    const meta: Record<string, MetaValue> = { ...first.meta };
    const also = [...new Set(incident.joined.map((episode) => episode.type))].filter(
      (type) => type !== first.type,
    );
    if (also.length > 0) meta.also = also.join(',');
    let durationMs: number | null = null;
    if (final) {
      const mono = Math.max(0, adapter.now() - first.startMono);
      const wall = adapter.wallNow() - first.startWall;
      durationMs = Math.min(MAX_DURATION_MS, Math.round(mono));
      // performance.now() can stop during system sleep and Date.now() jumps when the clock is changed.
      if (Math.abs(wall - mono) > tuning.clockMismatchMs) meta.wallDurationMs = Math.round(wall);
      if (endedBy) meta.endedBy = endedBy;
    }
    const event: ProctorEventInput = {
      id: first.id,
      type: first.type,
      clientTime: first.startWall,
      durationMs,
      questionId: first.questionId,
      meta: Object.keys(meta).length > 0 ? meta : null,
    };
    const isNew = !incident.emitted;
    incident.emitted = true;
    deliver(event, isNew, final);
  }

  /**
   * The episode is real (it outlasted the debounce). `announce` sends the early record; it is skipped when
   * the episode is closed in the same step.
   */
  function confirmEpisode(episode: Episode, announce = true): void {
    if (episode.confirmed) return;
    episode.confirmed = true;
    if (isAwayFamily(episode.type) && awayIncident) {
      episode.incident = awayIncident;
      awayIncident.open.add(episode);
      awayIncident.joined.push(episode);
      if (announce) emitIncident(awayIncident, false);
    } else {
      const incident: Incident = {
        first: episode,
        open: new Set([episode]),
        joined: [episode],
        emitted: false,
      };
      episode.incident = incident;
      if (isAwayFamily(episode.type)) awayIncident = incident;
      if (announce) emitIncident(incident, false);
    }
    publishState();
  }

  function closeEpisode(episode: Episode, endedBy?: string): void {
    const incident = episode.incident;
    if (!incident) return;
    incident.open.delete(episode);
    if (incident.open.size === 0) {
      if (awayIncident === incident) awayIncident = null;
      emitIncident(incident, true, endedBy);
    }
    publishState();
  }

  // ───────────────────────────── leaving the test ─────────────────────────────
  //
  // One episode runs from the first moment the page is hidden OR unfocused until it is visible AND focused
  // again. It becomes real in one of two ways:
  //   hidden path: the page was hidden for the debounce time in total;
  //   blur path:   the episode lasted the debounce time, outside a grace window.
  // Anything shorter is dropped without a trace. A real episode is a tab_switch if the page was hidden at any
  // point, otherwise a focus_lost.

  function hiddenFor(episode: AwayEpisode, now: number): number {
    return episode.hiddenMs + (episode.hiddenSince !== null ? now - episode.hiddenSince : 0);
  }

  function awayType(episode: AwayEpisode): 'tab_switch' | 'focus_lost' {
    return episode.everHidden ? 'tab_switch' : 'focus_lost';
  }

  /** Monotonic time at which a running candidate episode has to be confirmed. */
  function awayConfirmAt(episode: AwayEpisode): number {
    let blurPath = episode.startMono + debounceMs;
    if (episode.graceUntil > 0) blurPath = Math.max(blurPath, episode.graceUntil + debounceMs);
    if (episode.afterUnloadPrompt)
      blurPath = Math.max(blurPath, episode.startMono + tuning.unloadPromptMaxMs);
    const hiddenPath =
      episode.hiddenSince !== null
        ? episode.hiddenSince + Math.max(0, debounceMs - episode.hiddenMs)
        : Infinity;
    return Math.min(blurPath, hiddenPath);
  }

  function scheduleAwayConfirm(episode: AwayEpisode): void {
    if (episode.timer !== null) adapter.clearTimeout(episode.timer);
    const delay = Math.max(0, awayConfirmAt(episode) - adapter.now());
    episode.timer = adapter.setTimeout(() => {
      episode.timer = null;
      if (away !== episode || episode.confirmed) return;
      evaluateAway();
    }, delay);
  }

  function clearAwayTimer(episode: AwayEpisode): void {
    if (episode.timer !== null) adapter.clearTimeout(episode.timer);
    episode.timer = null;
  }

  function evaluateAway(): void {
    if (!running || !watchLeave || role === 'secondary') return;
    const hidden = adapter.isHidden();
    const awayNow = hidden || !adapter.hasFocus();
    const now = adapter.now();

    if (awayNow) {
      if (!away) {
        away = {
          ...newEpisode(hidden ? 'tab_switch' : 'focus_lost'),
          hiddenSince: hidden ? now : null,
          hiddenMs: 0,
          everHidden: hidden,
          timer: null,
          graceUntil: now < graceUntil ? graceUntil : 0,
          afterUnloadPrompt: now - lastBeforeUnload < tuning.unloadPromptWindowMs,
        };
        scheduleAwayConfirm(away);
        return;
      }
      const episode = away;
      let changed = false;
      if (hidden && episode.hiddenSince === null) {
        episode.hiddenSince = now;
        episode.everHidden = true;
        changed = true;
      } else if (!hidden && episode.hiddenSince !== null) {
        episode.hiddenMs += now - episode.hiddenSince;
        episode.hiddenSince = null;
        changed = true;
      }
      if (!episode.confirmed) {
        if (now >= awayConfirmAt(episode)) {
          episode.type = awayType(episode);
          clearAwayTimer(episode);
          confirmEpisode(episode);
        } else if (changed) {
          scheduleAwayConfirm(episode);
        }
      } else if (episode.type === 'focus_lost' && episode.everHidden) {
        // Same id, new type: someone who never returns is on record as a tab switch, not a focus loss. The
        // server keeps the type of a record it has already stored, so the details say it as well.
        episode.type = 'tab_switch';
        episode.meta.pageHidden = true;
        if (episode.incident) emitIncident(episode.incident, false);
        publishState();
      }
      return;
    }

    // Back: visible and focused.
    if (!away) return;
    const episode = away;
    away = null;
    clearAwayTimer(episode);
    if (episode.hiddenSince !== null) {
      episode.hiddenMs += now - episode.hiddenSince;
      episode.hiddenSince = null;
    }
    if (!episode.confirmed) {
      // Timers are throttled in background tabs, so the decision is taken here from measured durations.
      const duration = now - episode.startMono;
      if (duration < debounceMs) return;
      if (episode.hiddenMs < debounceMs) {
        const inGrace = episode.graceUntil > 0 && now <= episode.graceUntil + debounceMs;
        // "Leave site?" answered with Cancel: the page's own dialog took the focus, not the candidate.
        const unloadPrompt = episode.afterUnloadPrompt && duration < tuning.unloadPromptMaxMs;
        if (inGrace || unloadPrompt) return;
      }
      episode.type = awayType(episode);
      confirmEpisode(episode, false);
    } else {
      episode.type = awayType(episode);
    }
    closeEpisode(episode);
  }

  // ───────────────────────────── fullscreen ─────────────────────────────

  function noteFullscreenTransition(): void {
    graceUntil = Math.max(graceUntil, adapter.now() + tuning.fullscreenGraceMs);
  }

  function lockKeyboard(): void {
    if (!lockEscape || !adapter.lockKeys) return;
    adapter.lockKeys(['Escape']).catch(() => undefined);
  }

  function evaluateFullscreen(): void {
    if (!running || role === 'secondary') return;
    const fullscreen = adapter.isFullscreen();
    const now = adapter.now();
    if (fullscreen !== wasFullscreen) {
      noteFullscreenTransition();
      if (fullscreen) {
        everFullscreen = true;
        lockKeyboard();
      }
    }
    if (requireFullscreen) {
      if (wasFullscreen && !fullscreen && !fullscreenEpisode) {
        // Not confirmed at once: a reload or navigation also drops fullscreen just before the page dies.
        fullscreenEpisode = newEpisode('fullscreen_exit');
        const startedIn = generation;
        adapter.setTimeout(() => {
          if (generation === startedIn) evaluateFullscreen();
        }, debounceMs);
      } else if (
        !fullscreen &&
        fullscreenEpisode &&
        !fullscreenEpisode.confirmed &&
        now - fullscreenEpisode.startMono >= debounceMs
      ) {
        confirmEpisode(fullscreenEpisode);
      } else if (fullscreen && fullscreenEpisode) {
        const episode = fullscreenEpisode;
        fullscreenEpisode = null;
        // Shorter than the debounce: no human action, ignore.
        if (!episode.confirmed && now - episode.startMono >= debounceMs) confirmEpisode(episode, false);
        if (episode.confirmed) closeEpisode(episode);
      }
    }
    wasFullscreen = fullscreen;
    publishState();
  }

  // ───────────────────────────── extra displays ─────────────────────────────

  function evaluateMonitors(): void {
    if (!running || !watchMonitors || role === 'secondary') return;
    const extended = adapter.screenIsExtended();
    if (extended === true && !monitorEpisode) {
      monitorEpisode = newEpisode('multiple_monitors');
      confirmEpisode(monitorEpisode);
    } else if (extended === false && monitorEpisode) {
      const episode = monitorEpisode;
      monitorEpisode = null;
      closeEpisode(episode);
    }
    publishState();
  }

  // ───────────────────────────── clipboard, drag and drop, context menu, shortcuts ─────────────────────────────

  function transferMeta(event: AdapterEvent): Record<string, MetaValue> {
    const payload = adapter.readTransfer(event);
    return {
      length: payload.text.length,
      types: payload.types.join(',').slice(0, MAX_META_TEXT),
      files: payload.files,
    };
  }

  function onCopyOrCut(event: AdapterEvent, cut: boolean): void {
    if (adapter.isSelfManaged(event)) return;
    const field = adapter.editable(event);
    const text = field ? field.selectedText() : adapter.selectionText();
    event.preventDefault();
    event.stopPropagation();
    if (field) {
      // The candidate's own answer text: it may move around inside the test, through memory only.
      if (text.length === 0) return;
      clipboard.set(text);
      adapter.writeMarker(event, clipboard.marker, CLIPBOARD_NOTICE);
      if (cut) field.replaceSelection('');
      return;
    }
    if (text.length === 0) return;
    emitInstant(cut ? 'cut_blocked' : 'copy_blocked', { length: text.length, source: 'page' }, 'page');
  }

  function onPaste(event: AdapterEvent): void {
    if (adapter.isSelfManaged(event)) return;
    const payload = adapter.readTransfer(event);
    const field = adapter.editable(event);
    event.preventDefault();
    event.stopPropagation();
    if (clipboard.isOwn(payload)) {
      if (field && clipboard.has()) field.replaceSelection(clipboard.text);
      return;
    }
    if (!clipboard.isExternal(payload)) return;
    emitInstant('paste_blocked', transferMeta(event));
  }

  function onDrop(event: AdapterEvent): void {
    if (adapter.isSelfManaged(event)) return;
    event.preventDefault();
    event.stopPropagation();
    emitInstant('drop_blocked', transferMeta(event));
  }

  function onKeyDown(event: AdapterEvent): void {
    // A key the app handled itself (the code editor's Mod+F search, Mod+[ dedent) is not a browser shortcut.
    if (event.defaultPrevented) return;
    const combo = comboOf(event, isMac);
    if (combo === '' || !shortcuts.has(combo)) return;
    event.preventDefault();
    if (event.repeat) return;
    emitInstant(combo === 'Mod+P' ? printType : 'shortcut_blocked', { combo, prevented: true }, combo);
  }

  function onKeyUp(event: AdapterEvent): void {
    // Windows delivers PrintScreen only as keyup, and the capture itself cannot be prevented.
    if (event.key === 'PrintScreen')
      emitInstant(printType, { combo: 'PrintScreen', prevented: false }, 'PrintScreen');
  }

  // ───────────────────────────── offline and stalled page (information only) ─────────────────────────────

  function evaluateOnline(): void {
    if (!running) return;
    const online = adapter.isOnline();
    if (!online && !offlineEpisode) {
      offlineEpisode = newEpisode('network_offline');
      confirmEpisode(offlineEpisode);
    } else if (online && offlineEpisode) {
      const episode = offlineEpisode;
      offlineEpisode = null;
      closeEpisode(episode);
    }
  }

  /**
   * Timers of a visible page stop only when the computer sleeps or the browser suspends the page. Hidden
   * pages are throttled by every browser, so a gap during which the page was hidden says nothing (and is
   * a tab switch already).
   */
  function evaluateStall(): void {
    const wall = adapter.wallNow();
    const mono = adapter.now();
    const gapMs = Math.max(wall - lastTickWall, mono - lastTickMono);
    const wasHidden = hiddenSinceTick || adapter.isHidden();
    const since = { wall: lastTickWall, mono: lastTickMono };
    lastTickWall = wall;
    lastTickMono = mono;
    hiddenSinceTick = adapter.isHidden();
    if (!running || wasHidden || gapMs < PROCTOR_TUNING.stallMinMs) return;
    const episode = newEpisode('page_stalled');
    // The episode began when the page last ran. performance.now() may have stood still while the computer
    // slept, so the start is placed by the longer of the two gaps.
    episode.startWall = since.wall;
    episode.startMono = mono - gapMs;
    confirmEpisode(episode, false);
    closeEpisode(episode);
  }

  // ───────────────────────────── second tab ─────────────────────────────

  function becomePrimary(): void {
    role = 'primary';
    if (!isEnabled('second_tab') || !adapter.openChannel || channel) return;
    channel = adapter.openChannel(lockName);
    channel?.onMessage((message) => {
      if (!running || role !== 'primary') return;
      if (message && typeof message === 'object' && (message as { t?: unknown }).t === 'second_tab') {
        emitInstant('second_tab', { via: 'web_locks' }, 'second_tab');
      }
    });
  }

  function startSecondTabGuard(acquire: NonNullable<ProctorAdapter['acquireExclusive']>): void {
    const startedIn = generation;
    const takeLock = (handle: ExclusiveHandle) => {
      lockHandle = handle;
      channel?.close();
      channel = null;
      becomePrimary();
      attachDetectors();
      publishState();
    };
    acquire(lockName, false).then(
      (handle) => {
        if (startedIn !== generation) {
          handle?.release();
          return;
        }
        if (handle) {
          takeLock(handle);
          return;
        }
        // Another tab of this browser holds the lock: this one must not show the test.
        role = 'secondary';
        channel = adapter.openChannel?.(lockName) ?? null;
        channel?.post({ t: 'second_tab' });
        publishState();
        // The lock is released when the other tab's document dies; this tab then takes over.
        acquire(lockName, true).then(
          (next) => {
            if (startedIn !== generation) {
              next?.release();
              return;
            }
            if (next) takeLock(next);
          },
          () => undefined,
        );
      },
      () => {
        if (startedIn !== generation) return;
        // A failing API must not lock an honest candidate out.
        becomePrimary();
        attachDetectors();
        publishState();
      },
    );
  }

  // ───────────────────────────── wiring ─────────────────────────────

  function attachDetectors(): void {
    if (detectorsAttached || !running) return;
    detectorsAttached = true;
    const on = (
      target: EventTargetName,
      type: string,
      handler: (event: AdapterEvent) => void,
      capture = false,
    ) => {
      unsubscribers.push(adapter.on(target, type, handler, { capture }));
    };

    wasFullscreen = adapter.isFullscreen();
    if (wasFullscreen) {
      everFullscreen = true;
      lockKeyboard();
    }

    if (!reloadReported) {
      reloadReported = true;
      const navigationType = adapter.navigationType();
      if (navigationType === 'reload' || navigationType === 'back_forward' || options.resumed) {
        emitInstant('page_reload', {
          navType: navigationType ?? 'unknown',
          resumed: options.resumed === true,
        });
      }
    }

    if (watchLeave) {
      on('window', 'blur', evaluateAway);
      on('window', 'focus', evaluateAway);
      on('document', 'visibilitychange', evaluateAway);
      on('window', 'pageshow', evaluateAway);
      // Page Lifecycle: a frozen background tab fires `resume` when it runs again.
      on('document', 'resume', evaluateAway);
      on('window', 'beforeunload', () => {
        lastBeforeUnload = adapter.now();
      });
    }
    on('document', 'fullscreenchange', evaluateFullscreen);
    if (watchMonitors) on('screen', 'change', evaluateMonitors);
    on('window', 'pagehide', (event) => handlePageHide(event.persisted === true));

    if (isEnabled('copy_blocked')) on('document', 'copy', (event) => onCopyOrCut(event, false), true);
    if (isEnabled('cut_blocked')) on('document', 'cut', (event) => onCopyOrCut(event, true), true);
    if (isEnabled('paste_blocked')) on('document', 'paste', onPaste, true);
    if (isEnabled('drop_blocked')) {
      const cancel = (event: AdapterEvent) => {
        if (!adapter.isSelfManaged(event)) event.preventDefault();
      };
      // Nothing can be dragged out of the test page.
      on('document', 'dragstart', cancel, true);
      // Without this, `drop` does not fire everywhere and a dropped file navigates the tab away.
      on('document', 'dragover', cancel, true);
      on('document', 'drop', onDrop, true);
    }
    if (isEnabled('context_menu_blocked')) {
      on(
        'document',
        'contextmenu',
        (event) => {
          event.preventDefault();
          emitInstant('context_menu_blocked', {}, 'contextmenu');
        },
        true,
      );
    }
    if (isEnabled('shortcut_blocked')) {
      // Bubble phase on purpose: the editor's keymap runs first and marks what it handled.
      on('window', 'keydown', onKeyDown);
      on('window', 'keyup', onKeyUp);
    }
    on('window', 'online', evaluateOnline);
    on('window', 'offline', evaluateOnline);
    on('document', 'visibilitychange', () => {
      if (adapter.isHidden()) hiddenSinceTick = true;
    });
    lastTickWall = adapter.wallNow();
    lastTickMono = adapter.now();
    hiddenSinceTick = adapter.isHidden();
    intervals.push(adapter.setInterval(evaluateStall, PROCTOR_TUNING.stallPollMs));
    evaluateOnline();

    intervals.push(
      adapter.setInterval(() => {
        evaluateAway();
        evaluateFullscreen();
      }, tuning.watchdogMs),
    );
    // screen.isExtended has a change event, but only where the Window Management API exists.
    if (watchMonitors) intervals.push(adapter.setInterval(evaluateMonitors, PROCTOR_TUNING.monitorPollMs));

    evaluateMonitors();
    evaluateAway();
    publishState();
  }

  /** Unconfirmed candidates are dropped: a reload hides the page and leaves fullscreen just before it dies. */
  function handlePageHide(persisted: boolean): void {
    if (!running) return;
    const endedBy = persisted ? 'pagehide_bfcache' : 'pagehide';
    if (away && away.confirmed) {
      const episode = away;
      away = null;
      clearAwayTimer(episode);
      episode.type = awayType(episode);
      closeEpisode(episode, endedBy);
    }
    if (fullscreenEpisode && fullscreenEpisode.confirmed) {
      const episode = fullscreenEpisode;
      fullscreenEpisode = null;
      closeEpisode(episode, endedBy);
    }
    if (monitorEpisode) {
      const episode = monitorEpisode;
      monitorEpisode = null;
      closeEpisode(episode, endedBy);
    }
  }

  function start(): void {
    if (running) return;
    running = true;
    generation += 1;
    if (isEnabled('second_tab') && adapter.acquireExclusive) {
      // The detectors attach once this tab is known to be the only one.
      startSecondTabGuard(adapter.acquireExclusive.bind(adapter));
    } else {
      becomePrimary();
      attachDetectors();
    }
    publishState();
  }

  function stop(): void {
    if (!running) return;
    if (away) {
      const episode = away;
      away = null;
      clearAwayTimer(episode);
      if (episode.confirmed) {
        episode.type = awayType(episode);
        closeEpisode(episode, 'stop');
      }
    }
    for (const episode of [fullscreenEpisode, monitorEpisode, offlineEpisode]) {
      if (episode && episode.confirmed) closeEpisode(episode, 'stop');
    }
    fullscreenEpisode = null;
    monitorEpisode = null;
    offlineEpisode = null;
    awayIncident = null;
    running = false;
    generation += 1;
    detectorsAttached = false;
    for (const unsubscribe of unsubscribers) unsubscribe();
    unsubscribers = [];
    for (const interval of intervals) adapter.clearInterval(interval);
    intervals = [];
    lockHandle?.release();
    lockHandle = null;
    channel?.close();
    channel = null;
    if (lockEscape) adapter.unlockKeys?.();
    role = 'unknown';
    publishState();
  }

  async function requestFullscreen(): Promise<boolean> {
    noteFullscreenTransition();
    try {
      await adapter.requestFullscreen();
    } catch {
      // No user gesture, or the browser or a policy refuses fullscreen.
      publishState();
      return false;
    }
    evaluateFullscreen();
    return adapter.isFullscreen();
  }

  async function exitFullscreen(): Promise<void> {
    try {
      await adapter.exitFullscreen();
    } catch {
      // Not in fullscreen.
    }
    evaluateFullscreen();
  }

  return {
    start,
    stop,
    getState,
    requestFullscreen,
    exitFullscreen,
    clipboard,
    isEnabled,
    report(type, meta) {
      emitInstant(
        type,
        meta ?? {},
        type === 'paste_blocked' || type === 'drop_blocked' ? undefined : 'report',
      );
    },
    suspendAwayDetection(ms) {
      graceUntil = Math.max(graceUntil, adapter.now() + ms);
    },
    handlePageHide,
  };
}
