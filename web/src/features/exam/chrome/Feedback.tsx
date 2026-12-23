import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Info, WifiOff, X } from 'lucide-react';
import { Button } from '../../../components/ui';
import type { ExamSnapshot, ProctorNotice } from '../engine';

/** How long a notice about a blocked action stays. */
const NOTICE_MS = 6_000;
/** How long "back online" stays after the connection has returned. */
const RESTORED_MS = 5_000;

export const RESTORED_TEXT = 'You are back online. Your answers are being sent to the server.';

/**
 * A short, factual note after a blocked action (paste from outside, right-click menu, a browser shortcut).
 * One at a time, in a fixed place above the question, and it never moves the page.
 */
export function NoticeToast({ notice, onDismiss }: { notice: ProctorNotice | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(onDismiss, NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, onDismiss]);

  return (
    // Always mounted: screen readers announce what is added to a live region they already know.
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-[4.25rem] z-50 flex justify-center px-4"
    >
      {notice && (
        <div
          key={notice.id}
          className="pointer-events-auto flex max-w-xl animate-fade-in items-start gap-3 rounded-lg border border-line-strong bg-surface py-3 pr-2 pl-3.5 shadow-popover"
        >
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-secondary" />
          <p className="min-w-0 flex-1 text-sm">{notice.message}</p>
          <button
            type="button"
            aria-label="Dismiss this notice"
            onClick={onDismiss}
            className="-my-1 flex size-7 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-subtle hover:text-ink"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      )}
    </div>
  );
}

/** 'restored' for a few seconds after an offline or unreachable phase has ended. */
export function useConnectionPhase(
  connection: ExamSnapshot['connection'],
): ExamSnapshot['connection'] | 'restored' {
  const previous = useRef(connection);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    const before = previous.current;
    previous.current = connection;
    if (connection !== 'online') {
      setRestored(false);
      return;
    }
    if (before === 'online') return;
    setRestored(true);
    const timer = setTimeout(() => setRestored(false), RESTORED_MS);
    return () => clearTimeout(timer);
  }, [connection]);

  return connection === 'online' && restored ? 'restored' : connection;
}

interface ConnectionBannerProps {
  phase: ReturnType<typeof useConnectionPhase>;
  message: string | null;
  unsavedCount: number;
  onRetry: () => void;
}

/**
 * Says that the connection is gone and that working on is safe. It floats above the bottom bar instead of
 * pushing the page down: a question that jumps while the candidate is about to click an option could cost
 * a mark. "Hide" puts it away; the save state in the top bar keeps saying "Offline".
 */
export function ConnectionBanner({ phase, message, unsavedCount, onRetry }: ConnectionBannerProps) {
  const [hidden, setHidden] = useState(false);
  const connected = phase === 'online' || phase === 'restored';
  // Hidden for this interruption only: the next one shows the banner again.
  useEffect(() => {
    if (connected) setHidden(false);
  }, [connected]);
  if (phase === 'online' || (hidden && !connected)) return null;

  const restored = phase === 'restored';
  const Icon = restored ? CircleCheck : WifiOff;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[4.25rem] z-10 flex justify-center px-4">
      <div
        data-connection={phase}
        className={
          restored
            ? 'pointer-events-auto flex max-w-2xl animate-fade-in items-center gap-3 rounded-lg border border-success-line bg-success-soft px-4 py-3 shadow-popover'
            : 'pointer-events-auto flex max-w-2xl animate-fade-in items-start gap-3 rounded-lg border border-warning-line bg-warning-soft py-3 pr-3 pl-4 shadow-popover'
        }
      >
        <Icon
          aria-hidden
          className={
            restored ? 'size-4 shrink-0 text-success-ink' : 'mt-0.5 size-4 shrink-0 text-warning-ink'
          }
        />
        <div className="min-w-0 flex-1 text-sm">
          <p>{restored ? RESTORED_TEXT : message}</p>
          {!restored && unsavedCount > 0 && (
            <p className="mt-0.5 text-ink-secondary">
              {unsavedCount === 1 ? '1 answer is' : `${unsavedCount} answers are`} waiting to be sent.
            </p>
          )}
        </div>
        {!restored && (
          <div className="-my-0.5 flex shrink-0 items-center gap-1.5">
            <Button size="sm" onClick={onRetry}>
              Retry now
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setHidden(true)}>
              Hide
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * One polite live region for what happens away from the focus: time warnings and connection changes.
 * The text is replaced only when there is something new to say.
 */
export function useAnnouncement(
  snapshot: ExamSnapshot,
  phase: ReturnType<typeof useConnectionPhase>,
): string {
  const [text, setText] = useState('');
  const timeWarning = snapshot.timeWarning?.message ?? null;
  const connectionMessage = snapshot.connectionMessage;

  useEffect(() => {
    if (timeWarning) setText(timeWarning);
  }, [timeWarning]);
  useEffect(() => {
    if (phase === 'restored') setText(RESTORED_TEXT);
    else if (phase !== 'online' && connectionMessage) setText(connectionMessage);
  }, [phase, connectionMessage]);

  return text;
}
