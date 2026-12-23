/** Server time in the browser: countdowns and "connected" must not depend on the admin's computer clock. */
import { createContext, useContext, useSyncExternalStore } from 'react';
import { EXAM } from '../../../../../shared/constants';
import type { AttemptSummary } from '../../../../../shared/types';
import { cn } from '../../../lib/cn';
import { formatClock } from '../../../lib/format';
import { timeAgo } from './wording';

/** One timer for all cells, however many are on screen. Runs only while something shows a time. */
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((notify) => notify()), 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const currentSecond = () => Math.floor(Date.now() / 1000) * 1000;

/** Server time minus browser time, measured when the data arrived. */
export const ClockOffsetContext = createContext(0);

export function useServerNow(): number {
  return useSyncExternalStore(subscribe, currentSecond) + useContext(ClockOffsetContext);
}

export function isConnected(attempt: Pick<AttemptSummary, 'lastHeartbeatAt'>, now: number): boolean {
  return attempt.lastHeartbeatAt !== null && now - attempt.lastHeartbeatAt < EXAM.sessionAliveMs;
}

/** "32:10 left", counting down. */
export function TimeLeft({ attempt }: { attempt: AttemptSummary }) {
  const left = attempt.deadlineAt - useServerNow();
  return (
    <span className="whitespace-nowrap tabular-nums">
      {left > 0 ? `${formatClock(left)} left` : 'Time is up'}
    </span>
  );
}

/** Whether the exam page is in contact with the server right now. */
export function Connection({ attempt }: { attempt: AttemptSummary }) {
  const now = useServerNow();
  const connected = isConnected(attempt, now);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        aria-hidden
        className={cn('size-1.5 rounded-full', connected ? 'bg-success' : 'bg-line-control')}
      />
      {connected
        ? 'Connected'
        : attempt.lastHeartbeatAt === null
          ? 'Not connected'
          : `Last seen ${timeAgo(now - attempt.lastHeartbeatAt)}`}
    </span>
  );
}
