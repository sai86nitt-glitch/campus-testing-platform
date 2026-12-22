/** Device and browser requirements a test can impose (SPEC §6 system check, §7 rules). */
import type { ClientInfo, ProctoringSettings } from './types';

export type RequirementId = 'desktop' | 'browser' | 'single_monitor' | 'fullscreen';

export interface RequirementFailure {
  id: RequirementId;
  /** Shown to the candidate: what is wrong and what to do. */
  message: string;
}

type DeviceInfo = Pick<ClientInfo, 'userAgent' | 'touchPoints'> &
  Partial<Pick<ClientInfo, 'uaMobile' | 'pointerCoarse' | 'hoverNone' | 'screenWidth' | 'screenHeight'>>;

/** A phone-sized screen in CSS pixels. Not 600 or 768: a 1366×768 laptop at 150 % scaling reports 911×512. */
const PHONE_SCREEN_MAX_PX = 480;

/**
 * Phones and tablets (a usability gate, not a security control: every signal can be spoofed). The rules were
 * checked against emulated phones, tablets and laptops; a touchscreen laptop must pass, so touch points
 * alone never refuse a device.
 */
export function isMobileDevice(info: DeviceInfo): boolean {
  const ua = info.userAgent;
  // Chrome and Edge on Android say so themselves, even with "Desktop site" switched on.
  if (info.uaMobile === true) return true;
  if (/Android|iPhone|iPad|iPod|Windows Phone|webOS|BlackBerry|Opera Mini|IEMobile|Silk|Kindle/i.test(ua))
    return true;
  // iPadOS Safari identifies itself as a Mac, but macOS itself has no touch input.
  if (/Macintosh/i.test(ua) && info.touchPoints > 0) return true;
  // Touch-first device: the primary pointer is a finger and cannot hover. Touchscreen laptops report a fine
  // primary pointer (their touch screen only shows up in touchPoints).
  if (info.pointerCoarse === true && info.hoverNone === true) return true;
  const shortSide = Math.min(info.screenWidth ?? 0, info.screenHeight ?? 0);
  if (shortSide > 0 && shortSide < PHONE_SCREEN_MAX_PX) return true;
  return false;
}

/**
 * The requirements that can be judged from ClientInfo alone. The browser runs this in the system check and
 * the server repeats it on start/resume (the report is client-supplied, so this is a guard against honest
 * mistakes, not a security boundary). Fullscreen availability is checked only in the browser.
 */
export function checkClientRequirements(
  proctoring: ProctoringSettings,
  info: ClientInfo,
): RequirementFailure[] {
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
