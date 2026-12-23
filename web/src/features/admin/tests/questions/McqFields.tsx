import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { LIMITS } from '../../../../../../shared/constants';
import { Button, Checkbox, FieldError, IconButton, Textarea } from '../../../../components/ui';
import { cn } from '../../../../lib/cn';
import type { FieldErrors } from '../../../../lib/forms';
import { optionLetter } from '../../../../lib/format';
import { emptyOption, listOf, type OptionForm, type QuestionForm } from './model';
import { moveItem } from './order';

export function McqFields({
  form,
  errors,
  update,
  optionsLocked,
}: {
  form: QuestionForm;
  errors: FieldErrors;
  update: (change: Partial<QuestionForm>) => void;
  /** Attempts refer to the options, so none may be added or removed. */
  optionsLocked: boolean;
}) {
  const { options } = form;
  const correct = options.flatMap((o, i) => (o.correct ? [optionLetter(i)] : []));
  const several = correct.length > 1;
  const setOption = (index: number, change: Partial<OptionForm>) =>
    update({ options: options.map((o, i) => (i === index ? { ...o, ...change } : o)) });
  const correctError = errors.correctOptionIndexes ?? errors.options;

  return (
    <fieldset className="min-w-0">
      <legend className="font-medium">Options</legend>
      <p className="mt-0.5 mb-3 text-[13px] text-ink-muted">
        Tick every correct option. Options are shown to candidates exactly as typed, without formatting.
      </p>
      <ol className="space-y-2">
        {options.map((option, index) => {
          const letter = optionLetter(index);
          const error = errors[`options.${index}.text`];
          const errorId = `option-${option.key}-error`;
          return (
            <li key={option.key}>
              <div
                className={cn(
                  'flex items-start gap-3 rounded-lg border py-2 pr-2 pl-3',
                  option.correct ? 'border-success-line bg-success-soft' : 'border-line bg-surface',
                )}
              >
                <label className="mt-2 flex cursor-pointer items-center gap-2.5">
                  <Checkbox
                    checked={option.correct}
                    onCheckedChange={(checked) => setOption(index, { correct: checked })}
                    aria-label={`Option ${letter} is correct`}
                    error={index === 0 ? correctError : undefined}
                  />
                  <span className="w-4 font-medium text-ink-secondary">{letter}</span>
                </label>
                <div className="min-w-0 flex-1">
                  <Textarea
                    autoGrow
                    rows={1}
                    maxRows={8}
                    aria-label={`Option ${letter}`}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                    value={option.text}
                    onChange={(event) => setOption(index, { text: event.target.value })}
                  />
                  <FieldError id={errorId}>{error}</FieldError>
                </div>
                <span
                  className={cn(
                    'mt-2.5 w-14 shrink-0 text-[13px] font-medium text-success-ink',
                    !option.correct && 'invisible',
                  )}
                >
                  Correct
                </span>
                <span className="mt-0.5 flex shrink-0">
                  <IconButton
                    size="sm"
                    icon={ArrowUp}
                    label={`Move option ${letter} up`}
                    tooltip="Move up"
                    disabled={index === 0}
                    onClick={() => update({ options: moveItem(options, index, index - 1) })}
                  />
                  <IconButton
                    size="sm"
                    icon={ArrowDown}
                    label={`Move option ${letter} down`}
                    tooltip="Move down"
                    disabled={index === options.length - 1}
                    onClick={() => update({ options: moveItem(options, index, index + 1) })}
                  />
                  <IconButton
                    size="sm"
                    icon={X}
                    label={`Remove option ${letter}`}
                    tooltip="Remove"
                    disabled={optionsLocked || options.length <= LIMITS.minOptions}
                    onClick={() => update({ options: options.filter((o) => o !== option) })}
                  />
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      <FieldError>{correctError}</FieldError>

      <div className="mt-3 flex flex-wrap items-start gap-x-6 gap-y-3">
        {optionsLocked ? (
          <p className="text-[13px] text-ink-muted">
            Candidates have started this test, so options cannot be added or removed.
          </p>
        ) : options.length < LIMITS.maxOptions ? (
          <Button size="sm" icon={Plus} onClick={() => update({ options: [...options, emptyOption()] })}>
            Add option
          </Button>
        ) : (
          <p className="text-[13px] text-ink-muted">
            A question can have at most {LIMITS.maxOptions} options.
          </p>
        )}
      </div>

      <div className="mt-4 rounded-lg border border-line bg-canvas px-4 py-3">
        <p role="status" className="font-medium">
          {several
            ? `Several correct answers: ${listOf(correct)}`
            : correct.length === 1
              ? `One correct answer: ${correct[0]}`
              : 'No correct answer ticked yet'}
        </p>
        <p className="mt-0.5 text-ink-secondary">
          {several
            ? 'Candidates see checkboxes and must tick exactly these options to get the marks. There are no partial marks.'
            : form.multiSelect
              ? 'Candidates see checkboxes and must tick exactly this option to get the marks.'
              : 'Candidates choose one option.'}
        </p>
        {!several && (
          <Checkbox
            className="mt-2.5"
            checked={form.multiSelect}
            onCheckedChange={(multiSelect) => update({ multiSelect })}
            label="Let candidates tick more than one option"
            hint="Use this to avoid giving away that only one option is correct."
          />
        )}
      </div>
    </fieldset>
  );
}
