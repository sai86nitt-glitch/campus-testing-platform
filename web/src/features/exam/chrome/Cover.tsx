import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Maximize, MonitorOff, PanelsTopLeft, type LucideIcon } from 'lucide-react';
import { Alert, Button, Spinner } from '../../../components/ui';
import type { ExamSession, ExamSnapshot, OverlayState } from '../engine';

interface CoverProps {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}

/**
 * Hides the test completely (opaque, not a translucent backdrop: the questions must not stay readable) while
 * the top bar with the countdown stays in view. The exam underneath stays mounted, so nothing typed, no
 * scroll position and no undo history is lost when the cover goes away.
 */
function Cover({ icon, title, children, action }: CoverProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The button when there is one (Enter then does what the cover asks for), otherwise the message itself.
    const target = box.current?.querySelector<HTMLElement>('button:not(:disabled)') ?? box.current;
    target?.focus();
  }, []);

  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center overflow-y-auto bg-canvas p-6">
      <div
        ref={box}
        role="alertdialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        tabIndex={-1}
        className="w-full max-w-lg rounded-xl border border-line bg-surface px-8 py-8 outline-none"
      >
        <span
          aria-hidden
          className="flex size-11 items-center justify-center rounded-full border border-line-strong bg-subtle text-ink-secondary"
        >
          {icon}
        </span>
        <h2 id={`${id}-title`} className="mt-5 text-xl font-semibold">
          {title}
        </h2>
        <div id={`${id}-text`} className="mt-2 flex flex-col gap-3 leading-relaxed text-ink-secondary">
          {children}
        </div>
        {action && <div className="mt-6 flex flex-wrap gap-2">{action}</div>}
      </div>
    </div>
  );
}

const overlayIcons: Record<OverlayState['kind'], LucideIcon> = {
  fullscreen: Maximize,
  multiple_monitors: MonitorOff,
  second_tab: PanelsTopLeft,
};

/** The engine's blocking states: back to fullscreen, unplug the extra screen, already open in another tab. */
export function ProctorCover({ overlay, session }: { overlay: OverlayState; session: ExamSession }) {
  const [refused, setRefused] = useState(false);
  const Icon = overlayIcons[overlay.kind];

  return (
    <Cover
      icon={<Icon className="size-5" />}
      title={overlay.title}
      action={
        overlay.actionLabel && (
          <Button
            variant="primary"
            size="lg"
            onClick={() => {
              // Nothing may come before this call: browsers only allow fullscreen straight from the click.
              void session.enterFullscreen().then((entered) => setRefused(!entered));
            }}
          >
            {overlay.actionLabel}
          </Button>
        )
      }
    >
      <p>{overlay.message}</p>
      {overlay.kind === 'multiple_monitors' && (
        <p>The test comes back by itself as soon as only one screen is connected.</p>
      )}
      {refused && (
        <Alert tone="warning" role="alert">
          The browser did not switch to fullscreen. Press the button again. If that does not help, press F11
          (on a Mac: Control+Command+F).
        </Alert>
      )}
    </Cover>
  );
}

/** Between "Submit" (or time running out) and the server's confirmation. Can still return to the test. */
export function SubmittingCover({ snapshot, onRetry }: { snapshot: ExamSnapshot; onRetry: () => void }) {
  const { submit } = snapshot;
  const byTime = submit.trigger === 'time_expired';

  return (
    <Cover
      icon={<Spinner className="size-5" />}
      title={byTime ? 'Time is up. Submitting your test…' : 'Submitting your test…'}
      action={submit.state === 'retrying' && <Button onClick={onRetry}>Try again now</Button>}
    >
      <p>
        {byTime
          ? 'Your answers are being sent. Keep this page open until you see the confirmation.'
          : 'Keep this page open until you see the confirmation.'}
      </p>
      {submit.state === 'retrying' && submit.error && (
        <Alert tone="warning" role="alert">
          {submit.error}
        </Alert>
      )}
    </Cover>
  );
}
