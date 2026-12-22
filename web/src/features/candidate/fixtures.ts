import { vi } from 'vitest';
import type { CandidateHome, ProctoringSettings, PublicTestInfo } from '../../../../shared/types';

export const NOW = 1_800_000_000_000;

export const STRICT: ProctoringSettings = {
  detectTabSwitch: true,
  requireFullscreen: true,
  blockMultipleMonitors: true,
  blockCopyPaste: true,
  desktopOnly: true,
  maxViolations: 5,
};
export const RELAXED: ProctoringSettings = {
  detectTabSwitch: false,
  requireFullscreen: false,
  blockMultipleMonitors: false,
  blockCopyPaste: false,
  desktopOnly: false,
  maxViolations: 0,
};

export function publicTest(overrides: Partial<PublicTestInfo> = {}): PublicTestInfo {
  return {
    title: 'Campus Hiring 2026',
    description: '',
    durationMinutes: 45,
    accessMode: 'open',
    questionCounts: {
      mcq: 2,
      subjective: 1,
      coding: 0,
      total: 3,
      totalMarks: 12,
    },
    totalMarks: 12,
    candidateFields: { rollNumber: 'hidden', college: 'hidden', branch: 'hidden', phone: 'hidden' },
    accessCodeRequired: false,
    proctoring: STRICT,
    availability: { open: true },
    startsAt: null,
    endsAt: null,
    serverNow: NOW,
    appName: 'Campus Testing Platform',
    ...overrides,
  };
}

export function candidateHome(
  overrides: Partial<Omit<CandidateHome, 'test'>> & { test?: Partial<CandidateHome['test']> } = {},
): CandidateHome {
  const { test, ...rest } = overrides;
  return {
    candidate: { name: 'Asha Verma', email: 'asha@example.com' },
    attemptState: 'not_started',
    remainingMs: null,
    submittedAt: null,
    submitReason: null,
    ...rest,
    test: { ...publicTest(), instructions: '', ...test },
  };
}

/** What the system check reads from the browser. jsdom has neither of these, so it fails every requirement. */
export function stubDevice({ isExtended = false }: { isExtended?: boolean | undefined } = {}) {
  const device = { isExtended };
  const define = (target: object, key: string, get: () => unknown) =>
    Object.defineProperty(target, key, { get, configurable: true });
  define(window.screen, 'isExtended', () => device.isExtended);
  define(window.screen, 'width', () => 1440);
  define(window.screen, 'height', () => 900);
  define(document, 'fullscreenEnabled', () => true);
  let fullscreenElement: Element | null = null;
  define(document, 'fullscreenElement', () => fullscreenElement);
  const requestFullscreen = vi.fn(async () => void (fullscreenElement = document.documentElement));
  const exitFullscreen = vi.fn(async () => void (fullscreenElement = null));
  Object.assign(document.documentElement, { requestFullscreen });
  Object.assign(document, { exitFullscreen });
  return { device, requestFullscreen, exitFullscreen };
}
