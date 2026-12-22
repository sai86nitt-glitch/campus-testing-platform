import { memo, useEffect, useSyncExternalStore } from 'react';
import {
  AlarmClock,
  BookOpen,
  Check,
  Clock,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Badge, Button, IconButton, Spinner } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import { formatClock } from '../../../lib/format';
import type { ExamSession, ExamSnapshot, TimeWarning } from '../engine';
import { countdownTone, saveLabel, type CountdownTone, type SaveTone } from '../logic';

export const PALETTE_ID = 'exam-question-list';

interface TopBarProps {
  session: ExamSession;
  snapshot: ExamSnapshot;
  /** The test is hidden (overlay or submitting): only the time and the save state stay in use. */
  covered: boolean;
  paletteOpen: boolean;
  onTogglePalette: () => void;
  onShowInstructions: (() => void) | null;
  onSubmit: () => void;
}

/** Always on screen: which test, whose, how long is left, whether the work is safe, and the way out. */
export function TopBar({
  session,
  snapshot,
  covered,
  paletteOpen,
  onTogglePalette,
  onShowInstructions,
  onSubmit,
}: TopBarProps) {
  const { test, candidate } = session.exam;
  const { count, limit } = snapshot.violations;

  return (
    <header className="relative z-30 flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-3">
      <IconButton
        label={paletteOpen ? 'Hide the question list' : 'Show the question list'}
        icon={paletteOpen ? PanelLeftClose : PanelLeftOpen}
        aria-expanded={paletteOpen}
        aria-controls={PALETTE_ID}
        disabled={covered}
        onClick={onTogglePalette}
      />
      <div className="min-w-0 flex-1">
        <h1 className="truncate font-semibold" title={test.title}>
          {test.title}
        </h1>
        <p className="truncate text-[13px] text-ink-secondary" title={candidate.name}>
          {candidate.name}
        </p>
      </div>

      {count > 0 && (
        <Badge tone="warning" className="max-lg:hidden">
          {limit > 0
            ? `${count} of ${limit} warnings`
            : `${count} recorded ${count === 1 ? 'warning' : 'warnings'}`}
        </Badge>
      )}
      {onShowInstructions && (
        <Button
          variant="ghost"
          icon={BookOpen}
          disabled={covered}
          onClick={onShowInstructions}
          className="max-lg:hidden"
        >
          Instructions
        </Button>
      )}
      <SaveIndicator
        save={snapshot.save}
        connection={snapshot.connection}
        localBackup={snapshot.localBackup}
      />
      <div className="relative">
        <Countdown session={session} />
        {snapshot.timeWarning && !covered && (
          <TimeWarningNote warning={snapshot.timeWarning} onDismiss={session.dismissTimeWarning} />
        )}
      </div>
      <Button disabled={covered} onClick={onSubmit}>
        Submit test
      </Button>
    </header>
  );
}

const countdownLooks: Record<CountdownTone, string> = {
  normal: 'border-line bg-canvas text-ink',
  warning: 'border-warning-line bg-warning-soft text-warning-ink',
  danger: 'border-danger-line bg-danger-soft text-danger-ink',
};

/**
 * Subscribes to the clock store, so only this element repaints every second. It changes colour and icon at
 * the two warnings and never blinks. The time warnings are announced by the page's live region; the timer
 * itself stays silent for screen readers (role="timer") but can be read on demand.
 */
export function Countdown({ session }: { session: ExamSession }) {
  const clock = useSyncExternalStore(session.subscribeClock, session.getClockSnapshot);
  const tone = countdownTone(clock.remainingMs);
  const Icon = tone === 'normal' ? Clock : AlarmClock;

  return (
    <div
      role="timer"
      aria-label="Time left"
      data-tone={tone}
      className={cn(
        'flex h-9 min-w-28 items-center justify-center gap-2 rounded-lg border px-3 transition-colors duration-500',
        countdownLooks[tone],
      )}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="text-base font-semibold tabular-nums">{formatClock(clock.remainingMs)}</span>
      <span className="sr-only">left</span>
    </div>
  );
}

/** How long a time warning stays before it puts itself away; the coloured countdown keeps saying the same. */
const TIME_WARNING_MS = 12_000;

function TimeWarningNote({ warning, onDismiss }: { warning: TimeWarning; onDismiss: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, TIME_WARNING_MS);
    return () => clearTimeout(timer);
  }, [warning.thresholdMs, onDismiss]);

  // Floats under the countdown: a banner in the page would push the question down under the cursor.
  return (
    <div className="absolute top-full right-0 mt-2 flex w-80 animate-fade-in items-start gap-3 rounded-lg border border-warning-line bg-warning-soft py-3 pr-2 pl-3.5 shadow-popover">
      <AlarmClock aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-ink" />
      <p className="min-w-0 flex-1 text-sm">{warning.message}</p>
      <button
        type="button"
        aria-label="Dismiss the time warning"
        onClick={onDismiss}
        className="-my-1 flex size-7 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-warning-line/50 hover:text-ink"
      >
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}

const saveIcons: Record<Exclude<SaveTone, 'saving'>, LucideIcon> = {
  saved: Check,
  retrying: RefreshCw,
  offline: WifiOff,
};

const saveLooks: Record<SaveTone, string> = {
  saved: 'text-success-ink',
  saving: 'text-ink-secondary',
  retrying: 'text-warning-ink',
  offline: 'text-warning-ink',
};

/**
 * "Is my work safe?" in two short lines. The width is fixed so that the countdown next to it does not move
 * when the text changes between "Saving…" and "All answers saved".
 */
export const SaveIndicator = memo(function SaveIndicator({
  save,
  connection,
  localBackup,
}: Pick<ExamSnapshot, 'save' | 'connection' | 'localBackup'>) {
  const { tone, label, detail } = saveLabel(save, connection, localBackup);
  const Icon = tone === 'saving' ? null : saveIcons[tone];

  return (
    <div data-save-state={tone} className="flex w-48 shrink-0 items-center gap-2.5 max-md:hidden">
      <span className={cn('flex size-4 shrink-0 items-center justify-center', saveLooks[tone])} aria-hidden>
        {Icon ? <Icon className="size-4" /> : <Spinner className="size-4" />}
      </span>
      <div className="min-w-0 leading-tight">
        <p className="truncate text-[13px] font-medium">{label}</p>
        <p className="truncate text-xs text-ink-secondary tabular-nums">{detail}</p>
      </div>
    </div>
  );
});
