import { useEffect, useRef, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Clock, Info, MonitorX, type LucideIcon } from 'lucide-react';
import { Button, Spinner } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import { formatDateTime } from '../../../lib/format';
import type { ExamSession, ExamSnapshot } from '../engine';
import { endedTitle } from '../logic';

type Tone = 'neutral' | 'success' | 'warning';

const iconLooks: Record<Tone, string> = {
  neutral: 'border-line-strong bg-subtle text-ink-secondary',
  success: 'border-success-line bg-success-soft text-success-ink',
  warning: 'border-warning-line bg-warning-soft text-warning-ink',
};

interface MessageScreenProps {
  icon: LucideIcon;
  tone?: Tone;
  title: string;
  /** Who and which test, so a screenshot of this screen says what it is about. */
  context?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}

/**
 * A state that replaces the whole exam: one heading, a few sentences, at most two actions. The heading takes
 * the focus so that a screen reader announces the change.
 */
function MessageScreen({ icon: Icon, tone = 'neutral', title, context, children, actions }: MessageScreenProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-6 py-10 text-[15px]">
      <div className="w-full max-w-xl rounded-xl border border-line bg-surface px-8 py-9">
        <span
          className={cn('flex size-11 items-center justify-center rounded-full border', iconLooks[tone])}
          aria-hidden
        >
          <Icon className="size-5" />
        </span>
        <h1
          ref={heading}
          tabIndex={-1}
          className="mt-5 text-xl font-semibold break-words outline-none"
        >
          {title}
        </h1>
        {context && <p className="mt-1 break-words text-ink-secondary">{context}</p>}
        {children && <div className="mt-4 flex flex-col gap-3 leading-relaxed">{children}</div>}
        {actions && <div className="mt-7 flex flex-wrap gap-2">{actions}</div>}
      </div>
    </main>
  );
}

export function LoadingScreen() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas text-[15px]">
      <h1 className="sr-only">Your test</h1>
      <div role="status" className="flex items-center gap-3 text-ink-secondary">
        <Spinner className="size-5" />
        Loading your test…
      </div>
    </main>
  );
}

export function LoadErrorScreen({
  message,
  homePath,
  onRetry,
}: {
  message: string;
  homePath: string;
  onRetry: () => void;
}) {
  return (
    <MessageScreen
      icon={CircleAlert}
      tone="warning"
      title="The test could not be loaded"
      actions={
        <>
          <Button variant="primary" onClick={onRetry}>
            Try again
          </Button>
          <Button to={homePath}>Back to your test page</Button>
        </>
      }
    >
      <p>{message}</p>
      <p className="text-ink-secondary">
        The timer of a test that has started keeps running. Answers you already gave are safe: they are stored
        on the server and on this computer.
      </p>
    </MessageScreen>
  );
}

const contextOf = (session: ExamSession) => `${session.exam.test.title} · ${session.exam.candidate.name}`;

export function SubmittedScreen({
  session,
  snapshot,
  homePath,
}: {
  session: ExamSession;
  snapshot: ExamSnapshot;
  homePath: string;
}) {
  const ended = snapshot.ended;
  const reason = ended?.reason ?? null;
  const byTime = snapshot.submit.trigger === 'time_expired' || reason === 'time_expired';
  const byCandidate = reason === 'candidate' && !byTime;

  return (
    <MessageScreen
      icon={byCandidate ? CircleCheck : byTime ? Clock : Info}
      tone={byCandidate ? 'success' : 'neutral'}
      title={endedTitle(reason, snapshot.submit.trigger)}
      context={contextOf(session)}
      actions={<Button to={homePath}>Back to your test page</Button>}
    >
      <p>{ended?.message ?? 'This test has ended. You can close this window.'}</p>
      {ended && (ended.answeredCount != null || ended.submittedAt != null) && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 rounded-lg border border-line bg-canvas px-4 py-3">
          {ended.answeredCount != null && ended.questionCount != null && (
            <>
              <dt className="text-ink-secondary">Questions answered</dt>
              <dd className="font-medium tabular-nums">
                {ended.answeredCount} of {ended.questionCount}
              </dd>
            </>
          )}
          {ended.submittedAt != null && (
            <>
              <dt className="text-ink-secondary">Submitted</dt>
              <dd className="font-medium tabular-nums">{formatDateTime(ended.submittedAt)}</dd>
            </>
          )}
        </dl>
      )}
      <p className="text-ink-secondary">Results are not shown here. The organisers will contact you.</p>
    </MessageScreen>
  );
}

export function SupersededScreen({
  session,
  snapshot,
  homePath,
}: {
  session: ExamSession;
  snapshot: ExamSnapshot;
  homePath: string;
}) {
  return (
    <MessageScreen
      icon={MonitorX}
      title="This window is no longer active"
      context={contextOf(session)}
      actions={
        <Button variant="primary" to={homePath}>
          Continue the test in this window
        </Button>
      }
    >
      <p>{snapshot.supersededMessage}</p>
      <p className="text-ink-secondary">The timer keeps running while you switch.</p>
    </MessageScreen>
  );
}

export function FailedScreen({
  session,
  snapshot,
  homePath,
}: {
  session: ExamSession;
  snapshot: ExamSnapshot;
  homePath: string;
}) {
  return (
    <MessageScreen
      icon={CircleAlert}
      tone="warning"
      title="This test is not available right now"
      context={contextOf(session)}
      actions={
        <Button variant="primary" to={homePath}>
          Back to your test page
        </Button>
      }
    >
      <p>{snapshot.failure?.message ?? 'The server refused the last request.'}</p>
      <p className="text-ink-secondary">
        {snapshot.localBackup
          ? 'Answers that were not sent yet are kept on this computer. They are sent when you continue the test in this browser.'
          : 'Open your test page to see whether the test can be continued.'}
      </p>
    </MessageScreen>
  );
}
