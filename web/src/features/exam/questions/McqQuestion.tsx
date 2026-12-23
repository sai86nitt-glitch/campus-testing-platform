import { useId } from 'react';
import type { ExamMcqQuestion } from '../../../../../shared/types';
import { cn } from '../../../lib/cn';
import { optionLetter } from '../../../lib/format';
import type { AnswerState, ExamSession } from '../engine';

interface McqQuestionProps {
  question: ExamMcqQuestion;
  answer: AnswerState | undefined;
  editable: boolean;
  session: ExamSession;
}

/**
 * Radios for one answer, checkboxes for several. A choice is saved at once by the engine. Option text is
 * shown exactly as typed (not as Markdown): `__init__` or `2 * 3 * 4` must not turn into bold or italics.
 */
export function McqQuestion({ question, answer, editable, session }: McqQuestionProps) {
  const name = useId();
  const selected = answer?.response?.type === 'mcq' ? answer.response.selectedOptionIds : [];
  const multi = question.multiSelect;

  return (
    <fieldset disabled={!editable} className="min-w-0">
      <legend className="font-medium">{multi ? 'Select all that apply' : 'Choose one answer'}</legend>
      {multi && (
        <p className="mt-1 text-[13px] text-ink-secondary">
          More than one option can be correct. Marks are given only when exactly the correct options are
          selected.
        </p>
      )}
      <div className="mt-3 flex flex-col gap-2.5">
        {question.options.map((option, index) => {
          const checked = selected.includes(option.id);
          return (
            <label
              key={option.id}
              className={cn(
                'flex items-start gap-3 rounded-lg border px-4 py-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent',
                editable ? 'cursor-pointer' : 'cursor-not-allowed text-ink-muted',
                checked
                  ? 'border-accent bg-accent-soft'
                  : cn(
                      'border-line-control bg-surface',
                      editable && 'hover:border-ink-muted hover:bg-canvas',
                    ),
              )}
            >
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={name}
                value={option.id}
                checked={checked}
                onChange={(event) => {
                  if (multi) session.selectOption(question.id, option.id, event.target.checked);
                  else session.selectOption(question.id, option.id);
                }}
                className="mt-[3px] size-4 shrink-0 accent-accent outline-none"
              />
              <span aria-hidden className="w-5 shrink-0 font-medium text-ink-secondary">
                {optionLetter(index)}.
              </span>
              <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{option.text}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
