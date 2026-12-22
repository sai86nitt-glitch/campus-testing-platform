/** Device and browser requirements a test can impose (SPEC §6 system check, §7 rules). */
import type { ClientInfo, ProctoringSettings } from './types';

export type RequirementId = 'desktop' | 'browser' | 'single_monitor' | 'fullscreen';

export interface RequirementFailure {
  id: RequirementId;
  /** Shown to the candidate: what is wrong and what to do. */
  message: string;
}

type DeviceInfo = Pick<ClientInfo, 'userAgent' | 'touchPoints'>;

/** Phones and tablets. iPadOS Safari identifies itself as a Mac, so a "Mac" with a touch screen is an iPad. */
export function isMobileDevice(info: DeviceInfo): boolean {
  const ua = info.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile|Windows Phone|IEMobile|Opera Mini|Silk\//i.test(ua)) return true;
  if (/Macintosh/i.test(ua) && info.touchPoints > 1) return true;
  return false;
}

/**
 * The requirements that can be judged from ClientInfo alone. The browser runs this in the system check and
 * the server repeats it on start/resume (the report is client-supplied, so this is a guard against honest
 * mistakes, not a security boundary). Fullscreen availability is checked only in the browser.
 */
export function checkClientRequirements(proctoring: ProctoringSettings, info: ClientInfo): RequirementFailure[] {
  const failures: RequirementFailure[] = [];
  if (proctoring.desktopOnly && isMobileDevice(info)) {
    failures.push({
      id: 'desktop',
      message: 'This test must be taken on a laptop or desktop computer. Phones and tablets are not allowed.',
    });
  }
  if (proctoring.blockMultipleMonitors) {
    if (info.isExtended === null) {
      failures.push({
        id: 'browser',
        message:
          'This test needs a recent version of Google Chrome or Microsoft Edge on a computer, because it checks for extra monitors. Open your test link in Chrome or Edge.',
      });
    } else if (info.isExtended) {
      failures.push({
        id: 'single_monitor',
        message:
          'An extra display is connected. Disconnect the second monitor or projector (or switch it to "duplicate"/"mirror" off and unplug it), then check again.',
      });
    }
  }
  return failures;
}
