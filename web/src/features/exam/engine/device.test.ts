import { describe, expect, it } from 'vitest';
import { checkClientRequirements } from '../../../../../shared/device';
import { clientInfoSchema } from '../../../../../shared/schemas';
import type { ClientInfo } from '../../../../../shared/types';
import { BROWSER_ID_KEY, browserId, collectClientInfo, isStorageUsable, runSystemCheck } from './device';
import { MemoryStorage, PROCTORING_OFF } from './testing/fakes';

interface Device {
  userAgent: string;
  platform?: string;
  /** navigator.userAgentData.mobile; undefined = the browser has no userAgentData (Firefox, Safari). */
  uaMobile?: boolean;
  touchPoints?: number;
  pointerCoarse?: boolean;
  hoverNone?: boolean;
  screen: [number, number];
  viewport?: [number, number];
  devicePixelRatio?: number;
  /** screen.isExtended; undefined = the browser does not have it. */
  isExtended?: boolean;
  matchMedia?: false;
  fullscreen?: boolean;
  storage?: MemoryStorage | 'blocked';
}

/** A window that reports what the given device would. */
function fakeWindow(device: Device): Window {
  const [width, height] = device.screen;
  const [innerWidth, innerHeight] = device.viewport ?? [width, height - 80];
  const media: Record<string, boolean> = {
    '(pointer: coarse)': device.pointerCoarse ?? false,
    '(hover: none)': device.hoverNone ?? false,
  };
  const storage = device.storage ?? new MemoryStorage();
  const win = {
    navigator: {
      userAgent: device.userAgent,
      platform: device.platform ?? 'Win32',
      language: 'en-IN',
      maxTouchPoints: device.touchPoints ?? 0,
      ...(device.uaMobile === undefined ? {} : { userAgentData: { mobile: device.uaMobile } }),
    },
    screen: { width, height, ...(device.isExtended === undefined ? {} : { isExtended: device.isExtended }) },
    innerWidth,
    innerHeight,
    devicePixelRatio: device.devicePixelRatio ?? 1,
    ...(device.matchMedia === false
      ? {}
      : { matchMedia: (query: string) => ({ matches: media[query] ?? false }) }),
    document: {
      fullscreenEnabled: device.fullscreen ?? true,
      documentElement: device.fullscreen === false ? {} : { requestFullscreen: () => Promise.resolve() },
    },
    get localStorage() {
      if (storage === 'blocked') throw new DOMException('The operation is insecure.', 'SecurityError');
      return storage;
    },
  };
  return win as unknown as Window;
}

const UA = {
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  firefoxWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  pixel:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  chromeLinux:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  galaxyTab:
    'Mozilla/5.0 (Linux; Android 8.1.0; SM-T837A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
};

const touchFirst = { touchPoints: 5, pointerCoarse: true, hoverNone: true };

/** The devices of the prototype's device run (output/e2e-07-device-shell.txt), plus the desktop browsers. */
const MATRIX: Array<[name: string, device: Device, allowed: boolean]> = [
  [
    'desktop Chrome on Windows',
    { userAgent: UA.chromeWindows, uaMobile: false, screen: [1280, 720], isExtended: false },
    true,
  ],
  [
    'touchscreen laptop (ten touch points, but the primary pointer is a mouse)',
    { userAgent: UA.chromeWindows, uaMobile: false, touchPoints: 10, screen: [1366, 768], isExtended: false },
    true,
  ],
  [
    'small laptop at 150 % scaling (911×512 CSS pixels)',
    {
      userAgent: UA.chromeWindows,
      uaMobile: false,
      screen: [911, 512],
      devicePixelRatio: 1.5,
      isExtended: false,
    },
    true,
  ],
  [
    'desktop Firefox (no userAgentData, no screen.isExtended)',
    { userAgent: UA.firefoxWindows, screen: [1920, 1080] },
    true,
  ],
  ['MacBook with Safari', { userAgent: UA.safariMac, platform: 'MacIntel', screen: [1440, 900] }, true],
  [
    'phone: iPhone 15',
    { userAgent: UA.iphone, platform: 'iPhone', ...touchFirst, screen: [393, 852] },
    false,
  ],
  [
    'phone: Pixel 7',
    { userAgent: UA.pixel, platform: 'Linux armv81', uaMobile: true, ...touchFirst, screen: [412, 915] },
    false,
  ],
  [
    'phone with "Desktop site" switched on (desktop user agent)',
    {
      userAgent: UA.chromeLinux,
      platform: 'Linux armv81',
      uaMobile: true,
      ...touchFirst,
      screen: [412, 915],
    },
    false,
  ],
  [
    'tablet: iPad Pro 11',
    { userAgent: UA.ipad, platform: 'iPad', ...touchFirst, screen: [834, 1194] },
    false,
  ],
  [
    'tablet: Galaxy Tab S4 (no "Mobile" in the user agent)',
    { userAgent: UA.galaxyTab, platform: 'Linux armv81', ...touchFirst, screen: [712, 1138] },
    false,
  ],
  [
    'tablet with a desktop user agent (touch is its primary pointer)',
    {
      userAgent: UA.chromeLinux,
      platform: 'Linux armv81',
      uaMobile: false,
      ...touchFirst,
      touchPoints: 1,
      screen: [1366, 768],
    },
    false,
  ],
  [
    'iPad with the Mac user agent ("Request Desktop Website", the default on iPadOS)',
    { userAgent: UA.safariMac, platform: 'MacIntel', ...touchFirst, screen: [834, 1194] },
    false,
  ],
  [
    'iPad with the Mac user agent and a trackpad (fine pointer, but a Mac has no touch points)',
    { userAgent: UA.safariMac, platform: 'MacIntel', touchPoints: 5, screen: [834, 1194] },
    false,
  ],
];

describe('device matrix: collectClientInfo + checkClientRequirements', () => {
  const desktopOnly = { ...PROCTORING_OFF, desktopOnly: true };

  it.each(MATRIX)('%s', (_name, device, allowed) => {
    const win = fakeWindow(device);
    const info = collectClientInfo(win);
    // The start request is validated with this schema on the server.
    expect(clientInfoSchema.parse(info)).toEqual(info);
    const failures = checkClientRequirements(desktopOnly, info);
    expect(failures.map((failure) => failure.id)).toEqual(allowed ? [] : ['desktop']);
    const check = runSystemCheck(desktopOnly, win);
    expect(check.ok).toBe(allowed);
    expect(check.items.find((item) => item.id === 'desktop')).toMatchObject({
      required: true,
      status: allowed ? 'pass' : 'fail',
      message: allowed
        ? null
        : 'This test must be taken on a laptop or desktop computer. Phones and tablets are not allowed.',
    });
    // A test without the rule lets every device in.
    expect(checkClientRequirements(PROCTORING_OFF, info)).toEqual([]);
    expect(runSystemCheck(PROCTORING_OFF, win).ok).toBe(true);
  });

  it('covers every device class the rule was verified against', () => {
    expect(MATRIX.filter(([, , allowed]) => allowed)).toHaveLength(5);
    expect(MATRIX.filter(([, , allowed]) => !allowed)).toHaveLength(8);
  });
});

describe('collectClientInfo', () => {
  it('fills every field of ClientInfo from the browser', () => {
    const info = collectClientInfo(
      fakeWindow({
        userAgent: UA.chromeWindows,
        uaMobile: false,
        touchPoints: 10,
        pointerCoarse: false,
        hoverNone: false,
        screen: [1366, 768],
        viewport: [1350, 650],
        devicePixelRatio: 1.25,
        isExtended: true,
      }),
    );
    expect(info).toEqual({
      userAgent: UA.chromeWindows,
      platform: 'Win32',
      language: 'en-IN',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      screenWidth: 1366,
      screenHeight: 768,
      viewportWidth: 1350,
      viewportHeight: 650,
      devicePixelRatio: 1.25,
      isExtended: true,
      touchPoints: 10,
      uaMobile: false,
      pointerCoarse: false,
      hoverNone: false,
      browserId: info.browserId!,
    } satisfies Required<ClientInfo>);
    expect(info.browserId).toMatch(/^[0-9a-f]{32}$/);
  });

  describe('browserId', () => {
    const device = { userAgent: UA.chromeWindows, screen: [1366, 768] as [number, number] };

    it('is created once and stays the same for every later page in this browser', () => {
      const storage = new MemoryStorage();
      const first = collectClientInfo(fakeWindow({ ...device, storage })).browserId;
      expect(storage.getItem(BROWSER_ID_KEY)).toBe(first);
      expect(collectClientInfo(fakeWindow({ ...device, storage })).browserId).toBe(first);
      expect(browserId(fakeWindow({ ...device, storage }))).toBe(first);
      // The system check before the start already reports it.
      expect(runSystemCheck(PROCTORING_OFF, fakeWindow({ ...device, storage })).clientInfo.browserId).toBe(
        first,
      );
    });

    it('differs between browsers', () => {
      const one = browserId(fakeWindow(device));
      const other = browserId(fakeWindow(device));
      expect(one).not.toBe(other);
    });

    it('replaces a stored value the server would refuse', () => {
      for (const bad of ['', 'short', 'has spaces in it', 'x'.repeat(65)]) {
        const storage = new MemoryStorage();
        storage.setItem(BROWSER_ID_KEY, bad);
        const id = browserId(fakeWindow({ ...device, storage }));
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        expect(storage.getItem(BROWSER_ID_KEY)).toBe(id);
      }
    });

    it('is left out when the browser cannot keep it, and the rest is still accepted by the server', () => {
      const blocked = collectClientInfo(fakeWindow({ ...device, storage: 'blocked' }));
      expect('browserId' in blocked).toBe(false);
      expect(clientInfoSchema.safeParse(blocked).success).toBe(true);

      const full = new MemoryStorage();
      full.setItem = () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      };
      expect(browserId(fakeWindow({ ...device, storage: full }))).toBeUndefined();

      // A storage that accepts writes and forgets them would hand out a new label on every load.
      const forgetful = new MemoryStorage();
      forgetful.setItem = () => undefined;
      expect(browserId(fakeWindow({ ...device, storage: forgetful }))).toBeUndefined();
    });

    it('passes the schema of the start request', () => {
      const info = collectClientInfo(fakeWindow(device));
      expect(clientInfoSchema.parse(info).browserId).toBe(info.browserId);
    });
  });

  it('reports null, not false, for what the browser cannot tell', () => {
    const info = collectClientInfo(
      fakeWindow({ userAgent: UA.firefoxWindows, screen: [1920, 1080], matchMedia: false }),
    );
    expect(info.isExtended).toBeNull();
    expect(info.uaMobile).toBeNull();
    expect('pointerCoarse' in info).toBe(false);
    expect('hoverNone' in info).toBe(false);
  });

  it('keeps every value inside the limits of the server schema', () => {
    const win = fakeWindow({
      userAgent: 'x'.repeat(5_000),
      platform: 'p'.repeat(500),
      screen: [Number.NaN, -40],
      viewport: [10_000_000, Number.POSITIVE_INFINITY],
      devicePixelRatio: 4_000,
      touchPoints: 2.5,
    });
    const info = collectClientInfo(win);
    expect(clientInfoSchema.safeParse(info).success).toBe(true);
    expect(info.userAgent).toHaveLength(600);
    expect(info.platform).toHaveLength(100);
    expect(info).toMatchObject({
      screenWidth: 0,
      screenHeight: 0,
      viewportWidth: 100_000,
      viewportHeight: 0,
      devicePixelRatio: 100,
      touchPoints: 2,
    });
  });

  it('works in the real (jsdom) window', () => {
    const info = collectClientInfo();
    expect(info.userAgent).toBe(navigator.userAgent);
    expect(info.viewportWidth).toBe(window.innerWidth);
    expect(info.isExtended).toBeNull();
    expect(typeof info.timeZone).toBe('string');
  });
});

describe('runSystemCheck', () => {
  const desktop: Device = {
    userAgent: UA.chromeWindows,
    uaMobile: false,
    screen: [1920, 1080],
    isExtended: false,
  };
  const all = {
    ...PROCTORING_OFF,
    desktopOnly: true,
    blockMultipleMonitors: true,
    requireFullscreen: true,
  };
  const statuses = (proctoring: typeof all, device: Device) =>
    Object.fromEntries(
      runSystemCheck(proctoring, fakeWindow(device)).items.map((item) => [item.id, item.status]),
    );

  it('passes on a suitable computer and lists every check in display order', () => {
    const win = fakeWindow(desktop);
    const check = runSystemCheck(all, win);
    expect(check.ok).toBe(true);
    expect(check.items).toEqual([
      { id: 'desktop', label: 'Laptop or desktop computer', required: true, status: 'pass', message: null },
      { id: 'browser', label: 'Supported browser', required: true, status: 'pass', message: null },
      { id: 'single_monitor', label: 'Single screen', required: true, status: 'pass', message: null },
      { id: 'fullscreen', label: 'Fullscreen available', required: true, status: 'pass', message: null },
      {
        id: 'storage',
        label: 'Local backup of your answers',
        required: false,
        status: 'pass',
        message: null,
      },
    ]);
    // The same window: the browser label is kept in its storage.
    expect(check.clientInfo).toEqual(collectClientInfo(win));
  });

  it('fails when an extra screen is connected and the test forbids it', () => {
    const check = runSystemCheck(all, fakeWindow({ ...desktop, isExtended: true }));
    expect(check.ok).toBe(false);
    expect(check.items.find((item) => item.id === 'single_monitor')).toMatchObject({
      status: 'fail',
      message: expect.stringContaining('extra display is connected'),
    });
    expect(statuses(all, { ...desktop, isExtended: true })).toMatchObject({
      browser: 'pass',
      desktop: 'pass',
    });
  });

  it('asks for Chrome or Edge when the browser cannot report extra screens', () => {
    const firefox: Device = { userAgent: UA.firefoxWindows, screen: [1920, 1080] };
    const check = runSystemCheck(all, fakeWindow(firefox));
    expect(check.ok).toBe(false);
    expect(check.items.find((item) => item.id === 'browser')).toMatchObject({
      status: 'fail',
      message: expect.stringContaining('Google Chrome or Microsoft Edge'),
    });
    // The same browser is fine for a test that does not check monitors.
    expect(runSystemCheck({ ...all, blockMultipleMonitors: false }, fakeWindow(firefox)).ok).toBe(true);
  });

  it('fails when fullscreen is required and the browser does not offer it', () => {
    const embedded = { ...desktop, fullscreen: false };
    const check = runSystemCheck(all, fakeWindow(embedded));
    expect(check.ok).toBe(false);
    expect(check.items.find((item) => item.id === 'fullscreen')).toMatchObject({
      status: 'fail',
      message: expect.stringContaining('does not allow fullscreen'),
    });
    const relaxed = runSystemCheck({ ...all, requireFullscreen: false }, fakeWindow(embedded));
    expect(relaxed.ok).toBe(true);
    expect(relaxed.items.find((item) => item.id === 'fullscreen')).toMatchObject({
      required: false,
      status: 'pass',
    });
  });

  it('marks a rule the test does not have as not required, whatever the device', () => {
    const phone: Device = {
      userAgent: UA.pixel,
      uaMobile: true,
      ...touchFirst,
      screen: [412, 915],
      fullscreen: false,
    };
    const check = runSystemCheck(PROCTORING_OFF, fakeWindow(phone));
    expect(check.ok).toBe(true);
    expect(check.items.filter((item) => item.id !== 'storage')).toEqual(
      ['desktop', 'browser', 'single_monitor', 'fullscreen'].map((id) =>
        expect.objectContaining({ id, required: false, status: 'pass', message: null }),
      ),
    );
  });

  it('warns, without blocking the start, when localStorage cannot be used', () => {
    const full = new MemoryStorage();
    full.failWrites = true;
    for (const storage of [full, 'blocked'] as const) {
      const check = runSystemCheck(all, fakeWindow({ ...desktop, storage }));
      expect(check.ok).toBe(true);
      expect(check.items.at(-1)).toEqual({
        id: 'storage',
        label: 'Local backup of your answers',
        required: false,
        status: 'warning',
        message: expect.stringContaining('do not close or reload the page'),
      });
    }
  });

  it('leaves nothing behind in localStorage', () => {
    const storage = new MemoryStorage();
    expect(isStorageUsable(fakeWindow({ ...desktop, storage }))).toBe(true);
    expect(storage.length).toBe(0);
    expect(isStorageUsable()).toBe(true);
    expect(localStorage.length).toBe(0);
  });
});
