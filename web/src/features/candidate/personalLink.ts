/**
 * The browser remembers the personal link it received for each share link (SPEC §3), so opening the share
 * link again leads back to the same registration. Storage can be blocked or full: the candidate then simply
 * needs the link itself, so every access fails quietly.
 */
const PREFIX = 'ctp:personal-link:';

export const candidateHomePath = (inviteToken: string) => `/c/${encodeURIComponent(inviteToken)}`;
export const examPath = (inviteToken: string) => `${candidateHomePath(inviteToken)}/exam`;
export const landingPath = (shareToken: string) => `/t/${encodeURIComponent(shareToken)}`;

export function rememberPersonalLink(shareToken: string, inviteToken: string): void {
  try {
    window.localStorage.setItem(PREFIX + shareToken, inviteToken);
  } catch {
    // The personal page tells the candidate to keep the link.
  }
}

export function recallPersonalLink(shareToken: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + shareToken) || null;
  } catch {
    return null;
  }
}

export function forgetPersonalLink(shareToken: string): void {
  try {
    window.localStorage.removeItem(PREFIX + shareToken);
  } catch {
    // Nothing was stored either.
  }
}

/** The share link this browser used to get the given personal link, or null (invited, or another browser). */
export function shareTokenOf(inviteToken: string): string | null {
  try {
    const { localStorage } = window;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX) && localStorage.getItem(key) === inviteToken)
        return key.slice(PREFIX.length);
    }
  } catch {
    // Same as not knowing it.
  }
  return null;
}
