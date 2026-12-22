import { useSyncExternalStore } from 'react';
import { Markdown } from '../../../components/Markdown';
import { Alert, Button, Dialog } from '../../../components/ui';
import { formatClock, plural } from '../../../lib/format';
import type { ExamSession, ExamSnapshot, ViolationWarning } from '../engine';
import type { ExamSummary } from '../logic';

interface SubmitDialogProps {
  session: ExamSession;
  summary: ExamSummary;
  connection: ExamSnapshot['connection'];
  localBackup: boolean;
  /** Null when every question has an answer. */
  onGoToUnanswered: (() => void) | null;
  /** Null when no question is marked for review. */
  onGoToFlagged: (() => void) | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/** The last look before handing in: what is answered, what is not, and what submitting means right now. */
export function SubmitDialog({
  session,
  summary,
  connection,
  localBackup,
  onGoToUnanswered,
  onGoToFlagged,
  onCancel,
  onConfirm,
}: SubmitDialogProps) {
  const clock = useSyncExternalStore(session.subscribeClock, session.getClockSnapshot);
  const offline = connection !== 'online';

  return (
    <Dialog
      open
      onClose={onCancel}
      role="alertdialog"
      size="md"
      title="Submit your test?"
      description="After you submit, you cannot change your answers or come back to the questions."
      footer={
        <>
          <Button onClick={onCancel} data-autofocus="">
            Back to the test
          </Button>
          <Button variant="primary" onClick={onConfirm}>
            Submit test
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-3 gap-3">
        <SummaryTile label="Answered" value={summary.answered} total={summary.total} />
        <SummaryTile label="Not answered" value={summary.unanswered} total={summary.total} />
        <SummaryTile label="Marked for review" value={summary.flagged} total={summary.total} />
      </dl>

      <p className="mt-4 text-ink-secondary">
        Time left: <span className="font-medium text-ink tabular-nums">{formatClock(clock.remainingMs)}</span>
        . You can keep working until the time is up; the test is then submitted automatically.
      </p>

      {onGoToUnanswered && (
        <Alert
          tone="warning"
          className="mt-4"
          title={
            summary.unanswered === 1
              ? '1 question has no answer yet'
              : `${plural(summary.unanswered, 'question')} have no answer yet`
          }
          action={
            <Button size="sm" onClick={onGoToUnanswered}>
              Go to the first one
            </Button>
          }
        >
          Unanswered questions score nothing.
        </Alert>
      )}
      {onGoToFlagged && (
        <Alert
          className="mt-3"
          title={
            summary.flagged === 1
              ? '1 question is still marked for review'
              : `${plural(summary.flagged, 'question')} are still marked for review`
          }
          action={
            <Button size="sm" onClick={onGoToFlagged}>
              Review
            </Button>
          }
        >
          A mark is only a reminder for you. Marked questions are submitted like the others.
        </Alert>
      )}
      {offline && (
        <Alert tone="warning" className="mt-3" title="You are not connected right now">
          {localBackup
            ? 'If you submit now, your answers stay saved on this computer and the test is handed in as soon as the connection returns. Keep this page open until you see the confirmation.'
            : 'If you submit now, the test is handed in as soon as the connection returns. Keep this page open until you see the confirmation.'}
        </Alert>
      )}
    </Dialog>
  );
}

function SummaryTile({ label, value, total }: { label: string; value: number; total: number }) {
  return (
    <div className="rounded-lg border border-line bg-canvas px-3.5 py-3">
      <dt className="text-[13px] text-ink-secondary">{label}</dt>
      <dd className="mt-0.5 text-xl font-semibold tabular-nums">
        {value} <span className="text-sm font-normal text-ink-secondary">of {total}</span>
      </dd>
    </div>
  );
}

/** After a recorded violation: what was recorded, and what further ones lead to. One way to continue. */
export function ViolationDialog({
  warning,
  onDismiss,
}: {
  warning: ViolationWarning;
  onDismiss: () => void;
}) {
  return (
    <Dialog
      open
      onClose={onDismiss}
      role="alertdialog"
      size="sm"
      dismissible={false}
      title={warning.title}
      footer={
        <Button variant="primary" onClick={onDismiss} data-autofocus="">
          I understand
        </Button>
      }
    >
      <p className="leading-relaxed">{warning.message}</p>
      {warning.consequence && (
        <Alert tone="warning" className="mt-4">
          {warning.consequence}
        </Alert>
      )}
    </Dialog>
  );
}

export function InstructionsDialog({ instructions, onClose }: { instructions: string; onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="Instructions"
      description="The timer keeps running while you read."
      footer={
        <Button variant="primary" onClick={onClose}>
          Back to the test
        </Button>
      }
    >
      <Markdown links={false}>{instructions}</Markdown>
    </Dialog>
  );
}

/** The browser's Back button, or any other way out inside the app, while the test is running. */
export function LeaveBlockedDialog({ onStay }: { onStay: () => void }) {
  return (
    <Dialog
      open
      onClose={onStay}
      role="alertdialog"
      size="sm"
      title="Your test is still running"
      description="Going back would leave the test while the timer keeps running. To finish, use Submit test."
      footer={
        <Button variant="primary" onClick={onStay} data-autofocus="">
          Stay in the test
        </Button>
      }
    />
  );
}
