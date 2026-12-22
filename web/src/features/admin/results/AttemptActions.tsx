/** What an admin can do to an attempt, offered by the results list and the candidate report. */
import { useCallback, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, CircleStop, FileText, Link2, RotateCcw, Trash2 } from 'lucide-react';
import type { To } from 'react-router';
import { LIMITS } from '../../../../../shared/constants';
import { minutesSchema } from '../../../../../shared/schemas';
import type { AttemptSummary, Candidate, TestDetail } from '../../../../../shared/types';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Field,
  Input,
  MenuItem,
  MenuSeparator,
  useToast,
} from '../../../components/ui';
import { api, isApiError } from '../../../lib/api';
import { copyText } from '../../../lib/clipboard';
import { errorMessage, splitApiError, validate } from '../../../lib/forms';
import { formatClock, formatDateTime, formatScore, plural } from '../../../lib/format';
import { queryKeys } from '../../../lib/queryClient';
import { useServerNow } from './clock';

export type AttemptAction = 'extend' | 'submit' | 'reopen' | 'reset';

export interface ActionTarget {
  candidate: Candidate;
  attempt: AttemptSummary;
}

const MINUTE_MS = 60_000;
const DEFAULT_MINUTES = 10;

// ───────────────────────────── menu ─────────────────────────────

export interface AttemptMenuItemsProps {
  candidate: Candidate;
  attempt: AttemptSummary | null;
  /** Left out on the report itself. */
  reportLink?: To;
  onAction: (action: AttemptAction, target: ActionTarget) => void;
}

/** The items of a DropdownMenu. Only what is possible in the attempt's state is listed. */
export function AttemptMenuItems({ candidate, attempt, reportLink, onAction }: AttemptMenuItemsProps) {
  const toast = useToast();
  const copyLink = async () => {
    if (await copyText(candidate.inviteUrl))
      toast.success('Personal link copied', { description: `For ${candidate.name} only.` });
    else
      toast.error('Could not copy the link', {
        description: 'The browser refused. Copy the link from the Candidates tab instead.',
      });
  };
  const act = (action: AttemptAction) => () => attempt && onAction(action, { candidate, attempt });

  return (
    <>
      {attempt && reportLink && (
        <MenuItem icon={FileText} to={reportLink}>
          Open report
        </MenuItem>
      )}
      <MenuItem icon={Link2} onSelect={() => void copyLink()}>
        Copy personal link
      </MenuItem>
      {attempt && (
        <>
          <MenuSeparator />
          {attempt.status === 'in_progress' ? (
            <>
              <MenuItem icon={CalendarPlus} onSelect={act('extend')}>
                Extend time…
              </MenuItem>
              <MenuItem icon={CircleStop} onSelect={act('submit')}>
                Submit now…
              </MenuItem>
            </>
          ) : (
            <MenuItem icon={RotateCcw} onSelect={act('reopen')}>
              Reopen attempt…
            </MenuItem>
          )}
          <MenuItem icon={Trash2} tone="danger" onSelect={act('reset')}>
            Reset attempt…
          </MenuItem>
        </>
      )}
    </>
  );
}

// ───────────────────────────── dialogs ─────────────────────────────

type ActionTest = Pick<TestDetail, 'id' | 'durationMinutes'>;

interface ActionDialogProps extends ActionTarget {
  test: ActionTest;
  onClose: () => void;
  onDone: (message: string, description?: string) => void;
}

/**
 * One dialog at a time for the whole page, so that rows stay light. Render `dialog` once and call `open` from
 * the menus. `onReset` runs after an attempt was deleted, before the data is refreshed.
 */
export function useAttemptActions(test: ActionTest, onReset?: (target: ActionTarget) => void) {
  const [active, setActive] = useState<{ action: AttemptAction; target: ActionTarget } | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();

  const open = useCallback(
    (action: AttemptAction, target: ActionTarget) => setActive({ action, target }),
    [],
  );

  let dialog: ReactNode = null;
  if (active) {
    const { action, target } = active;
    const ActionDialog = DIALOGS[action];
    dialog = (
      <ActionDialog
        {...target}
        test={test}
        onClose={() => setActive(null)}
        onDone={(message, description) => {
          setActive(null);
          toast.success(message, { description });
          if (action === 'reset') {
            onReset?.(target);
            queryClient.removeQueries({ queryKey: queryKeys.attempt(target.attempt.id) });
          } else {
            void queryClient.invalidateQueries({ queryKey: queryKeys.attempt(target.attempt.id) });
          }
          // Counts of candidates and attempts also show on the dashboard and in the other tabs.
          void queryClient.invalidateQueries({ queryKey: queryKeys.tests.all });
        }}
      />
    );
  }
  return useMemo(() => ({ open, dialog }), [open, dialog]);
}

/** The attempt changed since the page was loaded, e.g. the candidate submitted meanwhile. Show it as it is now. */
function useRefreshOnConflict(attemptId: number, testId: number) {
  const queryClient = useQueryClient();
  return (error: unknown) => {
    if (!isApiError(error, 'invalid_attempt_state', 'not_found')) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.attempt(attemptId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.tests.results(testId) });
  };
}

function conflictMessage(error: unknown): string {
  return isApiError(error, 'not_found')
    ? 'This attempt no longer exists. Another admin may have reset it.'
    : errorMessage(error);
}

function MinutesDialog({
  title,
  confirmLabel,
  minutesLabel,
  hint,
  attempt,
  test,
  send,
  onSuccess,
  onClose,
  children,
}: {
  title: string;
  confirmLabel: string;
  minutesLabel: string;
  /** Says what the entered number means, e.g. the new end time. Null while the number is not usable. */
  hint: (minutes: number | null) => ReactNode;
  attempt: AttemptSummary;
  test: ActionTest;
  send: (minutes: number) => Promise<{ attempt: AttemptSummary }>;
  onSuccess: (minutes: number, attempt: AttemptSummary) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState(String(DEFAULT_MINUTES));
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const refreshOnConflict = useRefreshOnConflict(attempt.id, test.id);
  const range = `Enter whole minutes from 1 to ${LIMITS.maxExtendMinutes}`;

  const save = useMutation({
    mutationFn: send,
    onSuccess: (result, minutes) => onSuccess(minutes, result.attempt),
    onError: (error) => {
      const split = splitApiError(error, ['minutes']);
      setFieldError(split.fields.minutes ? range : null);
      setFormError(split.message && conflictMessage(error));
      refreshOnConflict(error);
    },
  });

  const parsed = validate(minutesSchema, { minutes: text.trim() === '' ? null : Number(text) });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    setFormError(null);
    setFieldError(parsed.ok ? null : range);
    if (parsed.ok) save.mutate(parsed.data.minutes);
  };

  if (formError && isApiError(save.error, 'invalid_attempt_state', 'not_found')) {
    // Trying again cannot help, and what the dialog says about the attempt is out of date.
    return (
      <Dialog open onClose={onClose} title={title} footer={<Button onClick={onClose}>Close</Button>}>
        <Alert tone="danger">{formError}</Alert>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={save.isPending ? () => undefined : onClose}
      onSubmit={submit}
      title={title}
      size="md"
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {formError && <Alert tone="danger">{formError}</Alert>}
        {children}
        <Field
          label={minutesLabel}
          required
          error={fieldError}
          hint={hint(parsed.ok ? parsed.data.minutes : null)}
        >
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={LIMITS.maxExtendMinutes}
            step={1}
            suffix="minutes"
            data-autofocus
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setFieldError(null);
            }}
            className="max-w-44"
          />
        </Field>
      </div>
    </Dialog>
  );
}

function ExtendDialog({ candidate, attempt, test, onClose, onDone }: ActionDialogProps) {
  const now = useServerNow();
  const left = attempt.deadlineAt - now;
  return (
    <MinutesDialog
      title={`Extend time for ${candidate.name}`}
      confirmLabel="Extend time"
      minutesLabel="Extra time"
      attempt={attempt}
      test={test}
      hint={(minutes) =>
        minutes === null
          ? `Whole minutes, up to ${LIMITS.maxExtendMinutes}.`
          : `New end: ${formatDateTime(attempt.deadlineAt + minutes * MINUTE_MS)}, ${formatClock(left + minutes * MINUTE_MS)} from now.`
      }
      send={(minutes) =>
        api('POST /api/admin/attempts/:id/extend', { params: { id: attempt.id }, body: { minutes } })
      }
      onSuccess={(minutes, updated) =>
        onDone(
          `${plural(minutes, 'minute')} added for ${candidate.name}`,
          `The test now ends at ${formatDateTime(updated.deadlineAt)}.`,
        )
      }
      onClose={onClose}
    >
      <p className="text-ink-secondary">
        {left > 0 ? `${formatClock(left)} left at the moment.` : 'The time has just run out.'} The
        candidate&rsquo;s countdown changes by itself within a few seconds; they do not need to reload the
        page.
      </p>
    </MinutesDialog>
  );
}

function ReopenDialog({ candidate, attempt, test, onClose, onDone }: ActionDialogProps) {
  return (
    <MinutesDialog
      title={`Reopen the attempt of ${candidate.name}?`}
      confirmLabel="Reopen attempt"
      minutesLabel="Time on the clock"
      attempt={attempt}
      test={test}
      hint={(minutes) =>
        minutes === null
          ? `Whole minutes, up to ${LIMITS.maxExtendMinutes}.`
          : `The countdown starts as soon as you reopen the attempt, not when the candidate returns.`
      }
      send={(minutes) =>
        api('POST /api/admin/attempts/:id/reopen', { params: { id: attempt.id }, body: { minutes } })
      }
      onSuccess={(minutes) =>
        onDone(
          `Attempt of ${candidate.name} reopened`,
          `They have ${plural(minutes, 'minute')}. Ask them to open their personal link and continue.`,
        )
      }
      onClose={onClose}
    >
      <ul className="list-disc space-y-1.5 pl-5 text-ink-secondary">
        <li>The candidate can change their answers and submit again. Their answers so far are kept.</li>
        <li>
          <strong className="font-medium text-ink">
            The score, all marks given by hand and your comments are deleted.
          </strong>{' '}
          Everything is graded again after the next submission.
        </li>
        <li>
          Recorded events stay in the report. The count towards the automatic submission starts again at 0.
        </li>
      </ul>
    </MinutesDialog>
  );
}

function SubmitDialog({ candidate, attempt, test, onClose, onDone }: ActionDialogProps) {
  const refreshOnConflict = useRefreshOnConflict(attempt.id, test.id);
  const submit = useMutation({
    mutationFn: () => api('POST /api/admin/attempts/:id/force-submit', { params: { id: attempt.id } }),
    onSuccess: () => onDone(`Test of ${candidate.name} submitted`, 'The answers are being graded.'),
    onError: refreshOnConflict,
  });
  return (
    <Dialog
      open
      onClose={submit.isPending ? () => undefined : onClose}
      role="alertdialog"
      title={`Submit the test of ${candidate.name} now?`}
      footer={
        <>
          <Button onClick={onClose} disabled={submit.isPending} data-autofocus>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => submit.mutate()} loading={submit.isPending}>
            Submit now
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {submit.isError && <Alert tone="danger">{conflictMessage(submit.error)}</Alert>}
        <ul className="list-disc space-y-1.5 pl-5 text-ink-secondary">
          <li>The test ends for the candidate at once, even though they still have time left.</li>
          <li>
            {plural(attempt.answeredCount, 'answer')} of {plural(attempt.questionCount, 'question')} saved so
            far {attempt.answeredCount === 1 ? 'is' : 'are'} graded. Anything typed in the last few seconds
            may be missing.
          </li>
          <li>If this was a mistake, you can reopen the attempt afterwards.</li>
        </ul>
      </div>
    </Dialog>
  );
}

function ResetDialog({ candidate, attempt, test, onClose, onDone }: ActionDialogProps) {
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshOnConflict = useRefreshOnConflict(attempt.id, test.id);
  const reset = useMutation({
    mutationFn: () => api('DELETE /api/admin/attempts/:id', { params: { id: attempt.id } }),
    onSuccess: () =>
      onDone(`Attempt of ${candidate.name} deleted`, 'They can start again with the same personal link.'),
    onError: refreshOnConflict,
  });
  const events = Object.values(attempt.eventCounts).reduce((sum, count) => sum + count, 0);
  const inProgress = attempt.status === 'in_progress';

  return (
    <Dialog
      open
      onClose={reset.isPending ? () => undefined : onClose}
      role="alertdialog"
      title={`Reset the attempt of ${candidate.name}?`}
      footer={
        <>
          <Button onClick={onClose} disabled={reset.isPending} data-autofocus>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={reset.isPending}
            onClick={() =>
              understood ? reset.mutate() : setError('Tick this box to confirm that you want to delete it')
            }
          >
            Delete attempt
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {reset.isError && <Alert tone="danger">{conflictMessage(reset.error)}</Alert>}
        <Alert tone="danger" role="note" title="This deletes the attempt permanently. It cannot be undone.">
          <ul className="list-disc space-y-1 pl-4">
            <li>
              All answers ({attempt.answeredCount} of {attempt.questionCount} questions answered)
            </li>
            {attempt.score !== null && (
              <li>
                The score ({formatScore(attempt.score)} of {formatScore(attempt.maxScore)}) with all marks and
                comments
              </li>
            )}
            <li>The complete event timeline ({plural(events, 'event')}), including every violation</li>
          </ul>
        </Alert>
        <p className="text-ink-secondary">
          {inProgress && 'The test stops for the candidate at once. '}
          They stay registered and can start from the beginning with the same personal link and the full{' '}
          {plural(test.durationMinutes, 'minute')}, as long as the test is published and its window is open.
        </p>
        <Checkbox
          checked={understood}
          onCheckedChange={(checked) => {
            setUnderstood(checked);
            setError(null);
          }}
          label="Delete the answers, the score and the events of this candidate"
          error={error}
        />
      </div>
    </Dialog>
  );
}

const DIALOGS = {
  extend: ExtendDialog,
  submit: SubmitDialog,
  reopen: ReopenDialog,
  reset: ResetDialog,
} satisfies Record<AttemptAction, unknown>;
