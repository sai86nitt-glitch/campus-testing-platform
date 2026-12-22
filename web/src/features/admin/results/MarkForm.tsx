import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import { LIMITS } from '../../../../../shared/constants';
import { round2 } from '../../../../../shared/scoring';
import { Alert, Button, Field, Input, Textarea } from '../../../components/ui';
import { focusFirstInvalid, splitApiError, type FieldErrors } from '../../../lib/forms';
import { formatNumber, formatScore } from '../../../lib/format';
import type { Draft } from './drafts';

/** The marks in a text box, or what is wrong with them. The API takes 0 to the maximum with 2 decimals. */
export function parseMarks(text: string, maxScore: number): { score: number } | { error: string } {
  const value = text.trim();
  if (value === '') return { error: 'Enter the marks' };
  const score = Number(value);
  if (!Number.isFinite(score) || score < 0 || score > maxScore)
    return { error: `Enter a number from 0 to ${formatScore(maxScore)}` };
  if (round2(score) !== score) return { error: 'Use at most 2 decimal places' };
  return { score };
}

/** Nothing, half and full marks: the three most common marks, one click each. */
export function quickMarks(maxScore: number): number[] {
  return [...new Set([0, round2(maxScore / 2), maxScore])];
}

export type SaveMode = 'stay' | 'next';

export interface MarkFormProps {
  maxScore: number;
  /** What is stored now; the form shows it until something is typed. */
  stored: { score: number | null; comment: string };
  draft: Draft | null;
  onDraftChange: (draft: Draft | null) => void;
  /** Rejects when saving failed; the form shows why. */
  onSave: (marks: { score: number; comment: string }, mode: SaveMode) => Promise<unknown>;
  /** Label of the button that saves and moves on. Without it the form only saves. */
  nextLabel?: string | null;
  saveLabel?: string;
  /** Closes a form that was opened on demand. */
  onCancel?: () => void;
  marksRef?: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  /** Extra keys in the marks box, such as N for the next answer. */
  onMarksKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/** Marks from 0 to the maximum plus a comment, for written answers and for score overrides. */
export function MarkForm({
  maxScore,
  stored,
  draft,
  onDraftChange,
  onSave,
  nextLabel,
  saveLabel = 'Save marks',
  onCancel,
  marksRef,
  autoFocus,
  onMarksKeyDown,
}: MarkFormProps) {
  const form = useRef<HTMLFormElement>(null);
  const quickLabel = useId();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState<SaveMode | null>(null);

  const saved: Draft = { score: stored.score === null ? '' : String(stored.score), comment: stored.comment };
  const values = draft ?? saved;
  const change = (next: Partial<Draft>) => {
    const value = { ...values, ...next };
    onDraftChange(value.score === saved.score && value.comment === saved.comment ? null : value);
    if (next.score !== undefined && errors.score) setErrors({ ...errors, score: '' });
  };

  const save = async (mode: SaveMode) => {
    if (saving) return;
    const marks = parseMarks(values.score, maxScore);
    setFormError(null);
    if ('error' in marks) {
      setErrors({ score: marks.error });
      focusFirstInvalid(form.current);
      return;
    }
    setErrors({});
    setSaving(mode);
    try {
      await onSave({ score: marks.score, comment: values.comment.trim() }, mode);
    } catch (error) {
      const split = splitApiError(error, ['score', 'comment']);
      setErrors(split.fields);
      setFormError(split.message);
      focusFirstInvalid(form.current);
    } finally {
      setSaving(null);
    }
  };

  const defaultMode: SaveMode = nextLabel ? 'next' : 'stay';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(defaultMode);
  };

  return (
    <form ref={form} noValidate onSubmit={submit} className="space-y-4">
      {formError && <Alert tone="danger">{formError}</Alert>}
      <Field
        label="Marks"
        error={errors.score || null}
        required
        hint={`From 0 to ${formatScore(maxScore)}, up to 2 decimals.`}
      >
        <Input
          ref={marksRef}
          type="number"
          inputMode="decimal"
          min={0}
          max={maxScore}
          step={0.5}
          autoFocus={autoFocus}
          value={values.score}
          onChange={(event) => change({ score: event.target.value })}
          onKeyDown={onMarksKeyDown}
          suffix={`of ${formatScore(maxScore)}`}
          className="max-w-40"
        />
      </Field>
      <div role="group" aria-labelledby={quickLabel} className="-mt-1 flex flex-wrap items-center gap-2">
        <span id={quickLabel} className="text-[13px] text-ink-secondary">
          Quick marks
        </span>
        {quickMarks(maxScore).map((score) => (
          <Button
            key={score}
            size="sm"
            aria-pressed={values.score !== '' && Number(values.score) === score}
            onClick={() => change({ score: String(score) })}
          >
            {formatScore(score)}
          </Button>
        ))}
      </div>
      <Field
        label="Comment"
        optional
        error={errors.comment}
        hint="For your team only. Candidates do not see it."
        aside={
          values.comment.length > LIMITS.graderCommentMaxChars * 0.8 &&
          `${formatNumber(values.comment.length)} / ${formatNumber(LIMITS.graderCommentMaxChars)}`
        }
      >
        <Textarea
          autoGrow
          rows={2}
          maxRows={8}
          maxLength={LIMITS.graderCommentMaxChars}
          value={values.comment}
          onChange={(event) => change({ comment: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void save(defaultMode);
            }
          }}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {nextLabel && (
          <Button type="submit" variant="primary" loading={saving === 'next'}>
            {nextLabel}
          </Button>
        )}
        <Button
          type={nextLabel ? 'button' : 'submit'}
          variant={nextLabel ? 'secondary' : 'primary'}
          loading={saving === 'stay'}
          onClick={nextLabel ? () => void save('stay') : undefined}
        >
          {saveLabel}
        </Button>
        {onCancel && (
          <Button
            variant="ghost"
            onClick={() => {
              onDraftChange(null);
              onCancel();
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
