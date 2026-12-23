/**
 * Every candidate-facing text the engine produces: overlays, the violation warning, small notices, time
 * warnings, connection banners and the end states. Pure functions, so the screens can also call them.
 *
 * The wording only claims what the browser can observe ("you left the test window"), never why.
 */
import type { SubmitReason } from '../../../../../shared/constants';
import type { ProctorEventType } from '../../../../../shared/proctor';
import type { ProctorBlock } from './proctor/types';

export interface OverlayText {
  title: string;
  message: string;
  /** Label of the button that calls enterFullscreen(); null when the candidate has to act outside the page. */
  actionLabel: string | null;
}

/** "2 seconds", "1 min 5 s". A missing duration reads "a moment". */
export function humanDuration(ms: number | null | undefined): string {
  if (ms == null) return 'a moment';
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function overlayText(block: ProctorBlock, everFullscreen: boolean): OverlayText {
  switch (block) {
    case 'second_tab':
      return {
        title: 'This test is already open in another tab',
        message:
          'Go back to the tab where you started the test. If you closed that tab, this one continues on its own within a few seconds.',
        actionLabel: null,
      };
    case 'multiple_monitors':
      return {
        title: 'Disconnect your extra screen',
        message:
          'An extra display is connected, so the test is hidden. Unplug the second monitor or projector to continue. The timer is still running. This has been recorded.',
        actionLabel: null,
      };
    case 'fullscreen':
      return everFullscreen
        ? {
            title: 'Return to fullscreen to continue',
            message:
              'You left fullscreen, so the test is hidden. The timer is still running. This has been recorded.',
            actionLabel: 'Return to fullscreen',
          }
        : {
            title: 'Enter fullscreen to continue',
            message: 'This test runs in fullscreen. The timer is still running.',
            actionLabel: 'Enter fullscreen',
          };
  }
}

/** What happened, for the warning shown after a violation episode has ended. */
export function violationText(type: ProctorEventType, durationMs: number | null): string {
  const duration = humanDuration(durationMs);
  switch (type) {
    case 'tab_switch':
      return `You left the test window for ${duration}. Switching to another tab, window or app during the test is not allowed. This has been recorded.`;
    case 'focus_lost':
      return `The test window was not active for ${duration}. Using another window or app during the test is not allowed. This has been recorded.`;
    case 'fullscreen_exit':
      return `You left fullscreen for ${duration}. The test must stay in fullscreen. This has been recorded.`;
    case 'multiple_monitors':
      return `An extra screen was connected for ${duration}. Only one screen may be used during the test. This has been recorded.`;
    default:
      return 'A rule of this test was broken. This has been recorded.';
  }
}

/** "Warning 2 of 5"; just "Warning" when the test only records violations. */
export function warningTitle(count: number, limit: number): string {
  return limit > 0 ? `Warning ${count} of ${limit}` : 'Warning';
}

/** What the next violations lead to; null when the test only records them. */
export function warningConsequence(count: number, limit: number): string | null {
  if (limit <= 0) return null;
  const remaining = limit - count;
  if (remaining <= 0) return 'The limit has been reached. Your test is being submitted.';
  if (remaining === 1)
    return 'This is your final warning. The next violation will submit your test automatically.';
  return `After ${remaining} more violations your test will be submitted automatically.`;
}

/** Short text for a toast after a blocked action; null for events that need no message. */
export function noticeText(type: ProctorEventType, meta?: Record<string, unknown> | null): string | null {
  switch (type) {
    case 'paste_blocked':
      return 'Pasting text from outside the test is not allowed. This has been recorded.';
    case 'copy_blocked':
      return 'Copying the test content is not allowed. This has been recorded.';
    case 'cut_blocked':
      return 'Cutting the test content is not allowed. This has been recorded.';
    case 'drop_blocked':
      return 'Dragging content into or out of the test is not allowed. This has been recorded.';
    case 'context_menu_blocked':
      return 'The right-click menu is switched off during the test.';
    case 'shortcut_blocked':
      return meta?.prevented === false
        ? 'The Print Screen key was pressed. This has been recorded.'
        : 'That keyboard shortcut is switched off during the test.';
    case 'second_tab':
      return 'This test was opened in a second tab. That tab cannot be used. This has been recorded.';
    default:
      return null;
  }
}

export function timeWarningText(thresholdMs: number): string {
  const minutes = Math.round(thresholdMs / 60_000);
  const left = minutes === 1 ? '1 minute left.' : `${minutes} minutes left.`;
  return `${left} Your test is submitted automatically when the time is up.`;
}

export function connectionText(
  connection: 'online' | 'reconnecting' | 'offline',
  localBackup: boolean,
): string | null {
  if (connection === 'online') return null;
  const kept = localBackup
    ? 'Keep working: your answers are saved on this computer and are sent when the connection returns.'
    : 'Keep this page open: your answers are sent when the connection returns.';
  const what = connection === 'offline' ? 'You are offline.' : 'The server cannot be reached right now.';
  return `${what} ${kept} The timer is still running.`;
}

export function endedText(reason: SubmitReason | null, maxViolations: number): string {
  switch (reason) {
    case 'candidate':
      return 'Your test has been submitted. You can close this window.';
    case 'time_expired':
      return 'Time is up. Your test was submitted automatically with the answers saved up to that point. You can close this window.';
    case 'violation_limit':
      return `Your test was submitted automatically because the limit of ${maxViolations} violations was reached. Your answers up to that point have been saved. You can close this window.`;
    case 'admin':
      return 'Your test was submitted by the organisers. Your answers up to that point have been saved. You can close this window.';
    default:
      return 'This test has ended. Your answers up to that point have been saved. You can close this window.';
  }
}

export const SUPERSEDED_TEXT =
  'This test was opened in another window or on another device, so it has stopped here. Continue there, or open your test link again to continue in this window.';

export function submitRetryText(localBackup: boolean): string {
  const kept = localBackup ? ' and your answers are saved on this computer' : '';
  return `Your test could not be submitted yet because the server cannot be reached. Keep this page open: it is retried automatically${kept}.`;
}
