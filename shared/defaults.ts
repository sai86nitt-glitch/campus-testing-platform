import type { TestSettings } from './types';

export const DEFAULT_TEST_SETTINGS: TestSettings = {
  shuffleQuestions: false,
  shuffleOptions: false,
  candidateFields: { rollNumber: 'optional', college: 'optional', branch: 'hidden', phone: 'hidden' },
  proctoring: {
    detectTabSwitch: true,
    requireFullscreen: true,
    blockMultipleMonitors: true,
    blockCopyPaste: true,
    desktopOnly: true,
    maxViolations: 5,
  },
};

/** Fills any missing keys of stored settings with defaults (settings JSON written by older versions). */
export function withDefaultSettings(partial: unknown): TestSettings {
  const p = (partial ?? {}) as Partial<TestSettings>;
  return {
    shuffleQuestions: p.shuffleQuestions ?? DEFAULT_TEST_SETTINGS.shuffleQuestions,
    shuffleOptions: p.shuffleOptions ?? DEFAULT_TEST_SETTINGS.shuffleOptions,
    candidateFields: { ...DEFAULT_TEST_SETTINGS.candidateFields, ...(p.candidateFields ?? {}) },
    proctoring: { ...DEFAULT_TEST_SETTINGS.proctoring, ...(p.proctoring ?? {}) },
  };
}
