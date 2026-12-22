import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { ExamSubjectiveQuestion } from '../../../../../shared/types';
import { Field, Textarea } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import type { AnswerState, ExamSession } from '../engine';
import { wordCount } from '../logic';

interface SubjectiveQuestionProps {
  question: ExamSubjectiveQuestion;
  answer: AnswerState | undefined;
  editable: boolean;
  session: ExamSession;
}

/** A written answer: plain text that grows with the writing, a word count, and a soft warning at the limit. */
export function SubjectiveQuestion({ question, answer, editable, session }: SubjectiveQuestionProps) {
  const text = answer?.response?.type === 'subjective' ? answer.response.text : '';
  const count = wordCount(text, question.maxWords);
  /** The engine's reason for refusing a change (longer than the server accepts). */
  const [refused, setRefused] = useState<string | null>(null);

  return (
    <div>
      <Field
        label="Your answer"
        hint={
          question.maxWords
            ? `Write up to about ${question.maxWords} words. Plain text only: formatting is not applied.`
            : 'Plain text only: formatting is not applied.'
        }
        error={refused}
        aside={
          <span className={cn('tabular-nums', count.over && 'font-medium text-warning-ink')}>
            {count.label}
          </span>
        }
      >
        <Textarea
          autoGrow
          rows={10}
          maxRows={26}
          value={text}
          readOnly={!editable}
          spellCheck
          onChange={(event) => {
            const value = event.target.value;
            const result = session.setResponse(
              question.id,
              value === '' ? null : { type: 'subjective', text: value },
            );
            setRefused(result.ok || result.reason !== 'too_long' ? null : result.message);
          }}
          className="text-[15px] leading-6"
        />
      </Field>
      {/* Always mounted, so that a screen reader announces the warning when it appears. */}
      <p role="status" className="mt-2 flex min-h-5 items-start gap-2 text-[13px] text-warning-ink">
        {count.warning && (
          <>
            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {count.warning}
          </>
        )}
      </p>
    </div>
  );
}
