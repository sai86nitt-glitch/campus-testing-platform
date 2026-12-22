/**
 * A ProctorAdapter for unit tests: a virtual clock plus hand-driven "browser" state. No DOM, no real timers.
 * The driver methods (switchTabAway, setFullscreen...) reproduce the event order measured in Chromium.
 */
import type {
  AdapterEvent,
  ClipboardPayload,
  EditableTarget,
  EventTargetName,
  ExclusiveHandle,
  ProctorAdapter,
  ProctorChannel,
} from '../proctor/types';

interface Timer {
  id: number;
  at: number;
  fn: () => void;
  every?: number;
}

export interface FakeEvent extends AdapterEvent {
  defaultPrevented: boolean;
  propagationStopped: boolean;
  /** What a clipboard or drag event carries. */
  payload?: ClipboardPayload;
  written?: { marker: string; notice: string };
  field?: FakeField | null;
  selfManaged?: boolean;
}

export class FakeField implements EditableTarget {
  constructor(
    public value = '',
    public start = 0,
    public end = 0,
  ) {}
  selectedText(): string {
    return this.value.slice(this.start, this.end);
  }
  replaceSelection(text: string): void {
    this.value = this.value.slice(0, this.start) + text + this.value.slice(this.end);
    this.start = this.end = this.start + text.length;
  }
}

/** Shared between FakeAdapter instances to simulate the tabs of one browser profile. */
export class FakeBrowserProfile {
  locks = new Map<string, { holder: object; waiters: Array<() => void> }>();
  channels = new Map<string, Set<{ listener?: (message: unknown) => void }>>();
}

export class FakeAdapter implements ProctorAdapter {
  mono = 1_000;
  wall = Date.UTC(2026, 11, 22, 9, 0, 0);
  private timers: Timer[] = [];
  private nextTimer = 1;
  private nextId = 1;
  private listeners = new Map<string, Array<(event: AdapterEvent) => void>>();

  hidden = false;
  focused = true;
  fullscreen = false;
  browserFullscreen = false;
  extended: boolean | undefined = false;
  online = true;
  mac = false;
  navType: string | undefined = 'navigate';
  pageSelection = '';
  fullscreenAllowed = true;
  lockedKeys: string[] | null = null;
  private tab = {};

  constructor(readonly profile = new FakeBrowserProfile()) {}

  // ── clock ──
  now = () => this.mono;
  wallNow = () => this.wall;
  uuid = () => `fake-uuid-${String(this.nextId++).padStart(4, '0')}`;
  setTimeout = (fn: () => void, ms: number) => {
    const timer = { id: this.nextTimer++, at: this.mono + Math.max(0, ms), fn };
    this.timers.push(timer);
    return timer.id;
  };
  clearTimeout = (handle: unknown) => {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  };
  setInterval = (fn: () => void, ms: number) => {
    const timer = { id: this.nextTimer++, at: this.mono + ms, fn, every: ms };
    this.timers.push(timer);
    return timer.id;
  };
  clearInterval = (handle: unknown) => this.clearTimeout(handle);
  timerCount = () => this.timers.length;

  /** Advances both clocks and runs the timers that fall due, in order. */
  advance(ms: number, wallSkewMs = 0): void {
    const target = this.mono + ms;
    for (;;) {
      const due = this.timers
        .filter((timer) => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.wall += Math.max(0, due.at - this.mono);
      this.mono = Math.max(this.mono, due.at);
      if (due.every) due.at += due.every;
      else this.timers = this.timers.filter((timer) => timer !== due);
      due.fn();
    }
    this.wall += target - this.mono + wallSkewMs;
    this.mono = target;
  }

  /** Advances the clocks without running timers: a throttled or frozen background tab, or a sleeping laptop. */
  jump(ms: number, wallExtraMs = 0): void {
    this.mono += ms;
    this.wall += ms + wallExtraMs;
    // They fire late, once the page runs again.
    for (const timer of this.timers) if (timer.at < this.mono) timer.at = this.mono;
  }

  // ── events ──
  on(target: EventTargetName, type: string, handler: (event: AdapterEvent) => void) {
    const key = `${target}:${type}`;
    this.listeners.set(key, [...(this.listeners.get(key) ?? []), handler]);
    return () => {
      this.listeners.set(
        key,
        (this.listeners.get(key) ?? []).filter((listener) => listener !== handler),
      );
    };
  }
  listenerCount(filter?: string): number {
    let count = 0;
    for (const [key, list] of this.listeners) if (!filter || key === filter) count += list.length;
    return count;
  }
  emit(target: EventTargetName, type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const event: FakeEvent = {
      type,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        event.defaultPrevented = true;
      },
      stopPropagation() {
        event.propagationStopped = true;
      },
      ...init,
    };
    for (const handler of [...(this.listeners.get(`${target}:${type}`) ?? [])]) handler(event);
    return event;
  }

  // ── drivers that mirror the real order of browser events ──
  blur(): void {
    this.focused = false;
    this.emit('window', 'blur');
  }
  focus(): void {
    this.focused = true;
    this.emit('window', 'focus');
  }
  hide(): void {
    this.hidden = true;
    this.emit('document', 'visibilitychange');
  }
  show(): void {
    this.hidden = false;
    this.emit('document', 'visibilitychange');
  }
  /** A real tab switch: blur, then hidden 1 to 5 ms later. */
  switchTabAway(): void {
    this.blur();
    this.advance(2);
    this.hide();
  }
  /** `focus` can arrive before `visibilitychange`. */
  switchTabBack(): void {
    this.focus();
    this.show();
  }
  setFullscreen(on: boolean): void {
    this.fullscreen = on;
    this.emit('document', 'fullscreenchange');
  }
  setExtended(on: boolean): void {
    this.extended = on;
    this.emit('screen', 'change');
  }
  setOnline(on: boolean): void {
    this.online = on;
    this.emit('window', on ? 'online' : 'offline');
  }
  key(key: string, init: Partial<FakeEvent> = {}): FakeEvent {
    return this.emit('window', 'keydown', { key, ...init });
  }

  // ── state ──
  isHidden = () => this.hidden;
  hasFocus = () => this.focused;
  isFullscreen = () => this.fullscreen;
  isBrowserFullscreen = () => this.browserFullscreen;
  requestFullscreen = async () => {
    if (!this.fullscreenAllowed) throw new TypeError('Permissions check failed');
    this.setFullscreen(true);
  };
  exitFullscreen = async () => {
    if (this.fullscreen) this.setFullscreen(false);
  };
  lockKeys = async (codes: string[]) => {
    this.lockedKeys = codes;
  };
  unlockKeys = () => {
    this.lockedKeys = null;
  };
  screenIsExtended = () => this.extended;
  isOnline = () => this.online;
  isMac = () => this.mac;
  navigationType = () => this.navType;

  // ── clipboard ──
  isSelfManaged = (event: AdapterEvent) => (event as FakeEvent).selfManaged === true;
  editable = (event: AdapterEvent) => (event as FakeEvent).field ?? null;
  selectionText = () => this.pageSelection;
  readTransfer = (event: AdapterEvent): ClipboardPayload =>
    (event as FakeEvent).payload ?? { text: '', marker: null, types: [], files: 0 };
  writeMarker = (event: AdapterEvent, marker: string, notice: string) => {
    (event as FakeEvent).written = { marker, notice };
  };

  // ── second tab ──
  acquireExclusive: ProctorAdapter['acquireExclusive'] = (
    name: string,
    wait: boolean,
  ): Promise<ExclusiveHandle | null> => {
    const locks = this.profile.locks;
    const handle = (): ExclusiveHandle => ({
      release: () => {
        const entry = locks.get(name);
        if (!entry || entry.holder !== this.tab) return;
        const next = entry.waiters.shift();
        if (next) next();
        else locks.delete(name);
      },
    });
    const entry = locks.get(name);
    if (!entry) {
      locks.set(name, { holder: this.tab, waiters: [] });
      return Promise.resolve(handle());
    }
    if (!wait) return Promise.resolve(null);
    return new Promise((resolve) => {
      entry.waiters.push(() => {
        entry.holder = this.tab;
        resolve(handle());
      });
    });
  };
  /** A browser without Web Locks: the proctor then attaches its detectors synchronously in start(). */
  withoutLocks(): this {
    this.acquireExclusive = undefined;
    return this;
  }
  /** The tab is closed or crashes: the browser releases its locks. */
  closeTab(): void {
    for (const [name, entry] of this.profile.locks) {
      if (entry.holder !== this.tab) continue;
      const next = entry.waiters.shift();
      if (next) next();
      else this.profile.locks.delete(name);
    }
  }
  openChannel = (name: string): ProctorChannel => {
    const members = this.profile.channels.get(name) ?? new Set();
    this.profile.channels.set(name, members);
    const me: { listener?: (message: unknown) => void } = {};
    members.add(me);
    return {
      post: (message) => {
        for (const other of members) if (other !== me) other.listener?.(message);
      },
      onMessage: (listener) => {
        me.listener = listener;
      },
      close: () => {
        members.delete(me);
      },
    };
  };
}

/** Lets pending promise continuations run. */
export async function flushPromises(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}
