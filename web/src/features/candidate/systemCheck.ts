/** The lines of the system-check card: the engine's results plus Python, worded for the candidate. */
import type { SystemCheckId, SystemCheckResult } from '../exam/engine';

export type CheckStatus = 'pass' | 'fail' | 'warning' | 'checking' | 'skipped';

export interface CheckLine {
  id: SystemCheckId | 'python';
  label: string;
  status: CheckStatus;
  message: string;
}

export type PythonCheck =
  | { status: 'idle' }
  /** `progress` (0 to 1) while Python is being downloaded, null while it starts and runs. */
  | { status: 'checking'; progress: number | null }
  | { status: 'pass' }
  | { status: 'warning'; reason: string };

const PASS_TEXT: Record<SystemCheckId, string> = {
  desktop: 'You are on a computer.',
  browser: 'This browser works with the test.',
  single_monitor: 'No extra screen is connected.',
  fullscreen: 'This browser can show the test in fullscreen.',
  storage: 'If the connection drops or the page reloads, your answers are kept on this computer.',
};

export function checkLines(
  check: SystemCheckResult,
  /** Null when the test has no coding questions. */
  python: PythonCheck | null,
): CheckLine[] {
  // Rules this test does not have always "pass" in the engine. Listing them would claim checks nobody made.
  const items = check.items.filter((item) => item.required || item.id === 'storage');
  const failed = (id: SystemCheckId) => items.some((item) => item.id === id && item.status === 'fail');
  // On a phone nearly everything else fails for the same reason: one clear line is enough.
  const wrongDevice = items.filter((item) => item.id === 'desktop' && item.status === 'fail');
  if (wrongDevice.length > 0) {
    return wrongDevice.map(({ id, label, message }) => ({
      id,
      label,
      status: 'fail',
      message: message ?? '',
    }));
  }

  const lines = items.map((item): CheckLine => {
    const { id, label } = item;
    if (id === 'single_monitor' && failed('browser'))
      return {
        id,
        label,
        status: 'skipped',
        message: 'This browser cannot tell whether an extra screen is connected.',
      };
    return { id, label, status: item.status, message: item.message ?? PASS_TEXT[id] };
  });
  if (python) lines.push(pythonLine(python));
  return lines;
}

function pythonLine(python: PythonCheck): CheckLine {
  const line = { id: 'python', label: 'Python for the coding questions' } as const;
  switch (python.status) {
    case 'idle':
    case 'checking': {
      const progress = python.status === 'checking' ? python.progress : null;
      return {
        ...line,
        status: 'checking',
        message:
          progress === null
            ? 'Starting Python in this browser.'
            : `Downloading Python: ${Math.round(progress * 100)}%. You do not have to wait for it.`,
      };
    }
    case 'pass':
      return { ...line, status: 'pass', message: 'You can run your code in this browser.' };
    case 'warning':
      return {
        ...line,
        status: 'warning',
        message: `${python.reason} You can still take the test and write your code: it is graded on our server. Only the Run buttons may not work. Try "Check again", or use a recent version of Chrome or Edge.`,
      };
  }
}

/** One sentence for the result, also announced to screen readers. */
export function checkSummary(lines: CheckLine[]): string {
  if (lines.some((line) => line.id === 'desktop' && line.status === 'fail'))
    return 'Open this page on a laptop or desktop computer. The other checks run there.';
  const failed = lines.filter((line) => line.status === 'fail').length;
  if (failed > 0)
    return failed === 1
      ? 'One requirement is not met. Fix it, then check again.'
      : `${failed} requirements are not met. Fix them, then check again.`;
  if (lines.some((line) => line.status === 'checking')) return 'Still checking Python.';
  if (lines.some((line) => line.status === 'warning')) return 'You can start the test, but read the warning.';
  return 'Everything is ready.';
}
