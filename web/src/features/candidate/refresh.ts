import type { Query } from '@tanstack/react-query';
import type { CandidateHome, PublicTestInfo } from '../../../../shared/types';

/** Once the time is up the server closes the attempt within its grace period; look again at this pace. */
const CLOSING_POLL_MS = 5_000;
const RETRY_MS = 15_000;
/** Timers overflow at about 24 days, and a laptop that slept should not trust a plan made days ago. */
const MAX_WAIT_MS = 6 * 60 * 60_000;
/** Ask just after the moment itself, so that a rounding difference does not bring back the old state. */
const MARGIN_MS = 500;

/** Time from the server's answer until the test opens or its window ends; null when neither is ahead. */
export function untilWindowChange(
  test: Pick<PublicTestInfo, 'availability' | 'startsAt' | 'endsAt' | 'serverNow'>,
): number | null {
  const { availability, startsAt, endsAt, serverNow } = test;
  if (!availability.open && availability.reason === 'not_started_yet' && startsAt != null)
    return startsAt - serverNow + MARGIN_MS;
  if (availability.open && endsAt != null) return endsAt - serverNow + MARGIN_MS;
  return null;
}

export function untilHomeChange(home: CandidateHome): number | null {
  if (home.attemptState === 'submitted') return null;
  if (home.attemptState === 'in_progress') {
    const remaining = home.remainingMs ?? 0;
    return remaining > 0 ? remaining + MARGIN_MS : CLOSING_POLL_MS;
  }
  return untilWindowChange(home.test);
}

/**
 * `refetchInterval` for a page that should update itself when the server's answer is about to change. There is
 * no steady polling on purpose: a whole college behind one address shares one rate limit.
 */
export function refetchWhenDue<T>(untilChange: (data: T) => number | null) {
  // The types of the query are left open so that this fits any query whose data is T.
  return (query: Pick<Query<T>, 'state'>): number | false => {
    const { data, status } = query.state;
    if (data === undefined) return false;
    const wait = untilChange(data);
    if (wait === null) return false;
    // The refresh at the planned moment failed: without this the next one would be a full wait away.
    if (status === 'error') return RETRY_MS;
    return Math.min(MAX_WAIT_MS, Math.max(MARGIN_MS, wait));
  };
}
