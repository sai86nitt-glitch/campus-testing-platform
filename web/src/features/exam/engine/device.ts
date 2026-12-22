/**
 * What the browser reports about the device (ClientInfo, sent with POST …/start) and the system check that
 * runs before a test starts. The rules themselves are in shared/device.ts and the server repeats them; this
 * file adds the checks only a browser can make (fullscreen available, storage usable).
 *
 * Everything here is a usability gate, not a security control: each signal can be spoofed.
 */
import {
  checkClientRequirements,
  type RequirementFailure,
  type RequirementId,
} from '../../../../../shared/device';
import type { ClientInfo, ProctoringSettings } from '../../../../../shared/types';

const clampNumber = (value: unknown, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;

const clampText = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.slice(0, max) : '';

function mediaMatches(win: Window, query: string): boolean | undefined {
  if (typeof win.matchMedia !== 'function') return undefined;
  try {
    return win.matchMedia(query).matches;
  } catch {
    return undefined;
  }
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    return '';
  }
}

/** Not under the `ctp:exam:` prefix of the answer backups, which are cleared attempt by attempt. */
export const BROWSER_ID_KEY = 'ctp:browser-id';
const BROWSER_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function randomId(win: Window): string {
  const bytes = new Uint8Array(16);
  const source = (win as unknown as { crypto?: Crypto }).crypto ?? globalThis.crypto;
  if (typeof source?.getRandomValues === 'function') source.getRandomValues(bytes);
  // Not a secret, only a label: Math.random is good enough where there is no crypto (plain-http pages).
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * A random label this browser profile keeps in localStorage, so that the server can tell "the same browser
 * came back" from "another browser or device took the test over". It says nothing about the person or the
 * machine, and a private window or cleared site data gets a new one.
 *
 * Undefined when the page cannot keep it: a label that changes on every load would make every reload look
 * like another browser, and no label at all is the honest answer.
 */
export function browserId(win: Window = window): string | undefined {
  try {
    const storage = win.localStorage;
    const stored = storage.getItem(BROWSER_ID_KEY);
    if (stored !== null && BROWSER_ID_PATTERN.test(stored)) return stored;
    const created = randomId(win);
    storage.setItem(BROWSER_ID_KEY, created);
    return storage.getItem(BROWSER_ID_KEY) === created ? created : undefined;
  } catch {
    return undefined;
  }
}

/** Every field of ClientInfo, clamped to what the server's schema accepts. */
export function collectClientInfo(win: Window = window): ClientInfo {
  const { navigator: nav, screen } = win;
  const uaData = (nav as unknown as { userAgentData?: { mobile?: unknown } }).userAgentData;
  const isExtended = (screen as unknown as { isExtended?: unknown } | undefined)?.isExtended;
  const info: ClientInfo = {
    userAgent: clampText(nav.userAgent, 600),
    platform: clampText(nav.platform, 100),
    language: clampText(nav.language, 40),
    timeZone: clampText(timeZone(), 80),
    screenWidth: clampNumber(screen?.width, 100_000),
    screenHeight: clampNumber(screen?.height, 100_000),
    viewportWidth: clampNumber(win.innerWidth, 100_000),
    viewportHeight: clampNumber(win.innerHeight, 100_000),
    devicePixelRatio: clampNumber(win.devicePixelRatio, 100),
    // Only Chromium has screen.isExtended; null tells the server that this browser cannot tell.
    isExtended: typeof isExtended === 'boolean' ? isExtended : null,
    touchPoints: Math.floor(clampNumber(nav.maxTouchPoints, 100)),
    uaMobile: typeof uaData?.mobile === 'boolean' ? uaData.mobile : null,
  };
  const pointerCoarse = mediaMatches(win, '(pointer: coarse)');
  const hoverNone = mediaMatches(win, '(hover: none)');
  if (pointerCoarse !== undefined) info.pointerCoarse = pointerCoarse;
  if (hoverNone !== undefined) info.hoverNone = hoverNone;
  const id = browserId(win);
  if (id !== undefined) info.browserId = id;
  return info;
}

export type SystemCheckId = RequirementId | 'storage';

export interface SystemCheckItem {
  id: SystemCheckId;
  /** Short name for the checklist. */
  label: string;
  /** The test's rules need this. A failed required item blocks the start. */
  required: boolean;
  /** pass, fail (required and not met) or warning (not met, but the test can start). */
  status: 'pass' | 'fail' | 'warning';
  /** What is wrong and what to do; null when the item passes. */
  message: string | null;
}

export interface SystemCheckResult {
  /** No required item failed. */
  ok: boolean;
  /** Send this with POST /api/candidate/:inviteToken/start. */
  clientInfo: ClientInfo;
  items: SystemCheckItem[];
}

const LABELS: Record<SystemCheckId, string> = {
  desktop: 'Laptop or desktop computer',
  browser: 'Supported browser',
  single_monitor: 'Single screen',
  fullscreen: 'Fullscreen available',
  storage: 'Local backup of your answers',
};

function fullscreenAvailable(win: Window): boolean {
  const doc = win.document;
  return doc.fullscreenEnabled === true && typeof doc.documentElement?.requestFullscreen === 'function';
}

/** Whether localStorage accepts a write (it throws in some private modes and when the disk quota is used up). */
export function isStorageUsable(win: Window = window): boolean {
  try {
    const storage = win.localStorage;
    const key = 'ctp:storage-check';
    storage.setItem(key, '1');
    const read = storage.getItem(key);
    storage.removeItem(key);
    return read === '1';
  } catch {
    return false;
  }
}

/**
 * The system-check step: one item per requirement, in display order. Run it again when the candidate presses
 * "Check again" (unplugging a monitor does not notify the page everywhere).
 */
export function runSystemCheck(proctoring: ProctoringSettings, win: Window = window): SystemCheckResult {
  const clientInfo = collectClientInfo(win);
  const failures = new Map<RequirementId, RequirementFailure>(
    checkClientRequirements(proctoring, clientInfo).map((failure) => [failure.id, failure]),
  );
  const fullscreenMessage =
    'This browser does not allow fullscreen for this page. Use a recent version of Google Chrome or Microsoft Edge on a computer, and open your test link in a normal browser window.';
  if (!fullscreenAvailable(win)) failures.set('fullscreen', { id: 'fullscreen', message: fullscreenMessage });

  const required: Record<RequirementId, boolean> = {
    desktop: proctoring.desktopOnly,
    browser: proctoring.blockMultipleMonitors,
    single_monitor: proctoring.blockMultipleMonitors,
    fullscreen: proctoring.requireFullscreen,
  };
  const items: SystemCheckItem[] = (Object.keys(required) as RequirementId[]).map((id) => {
    // A requirement the test does not have always passes.
    const failure = required[id] ? failures.get(id) : undefined;
    return {
      id,
      label: LABELS[id],
      required: required[id],
      status: failure ? 'fail' : 'pass',
      message: failure ? failure.message : null,
    };
  });
  const storageOk = isStorageUsable(win);
  items.push({
    id: 'storage',
    label: LABELS.storage,
    required: false,
    status: storageOk ? 'pass' : 'warning',
    message: storageOk
      ? null
      : 'This browser does not let the page keep a backup of your answers on this computer. You can take the test, but do not close or reload the page while it shows unsaved answers.',
  });
  return { ok: items.every((item) => item.status !== 'fail'), clientInfo, items };
}
