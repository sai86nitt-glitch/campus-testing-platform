import { Flag } from 'lucide-react';
import type { ExamQuestion } from '../../../../../shared/types';
import { Badge } from '../../../components/ui';
import { marksLabel, negativeMarksLabel, QUESTION_TYPE_LABEL, UNNAMED_SECTION } from '../logic';

/** Focused whenever another question comes on screen, so keyboard and screen-reader users start at its top. */
export const QUESTION_HEADING_ID = 'exam-question-heading';

interface QuestionHeaderProps {
  question: ExamQuestion;
  /** Position in the test, starting at 1. */
  number: number;
  total: number;
  flagged: boolean;
}

/** Where the candidate is, what kind of question it is and what it is worth. */
export function QuestionHeader({ question, number, total, flagged }: QuestionHeaderProps) {
  const negative = negativeMarksLabel(question);
  const section = question.section.trim();
  const type = QUESTION_TYPE_LABEL[question.type];

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 id={QUESTION_HEADING_ID} tabIndex={-1} className="text-lg font-semibold outline-none">
        Question {number} <span className="font-normal text-ink-secondary">of {total}</span>
      </h2>
      {section && section !== UNNAMED_SECTION && (
        <Badge className="max-w-56">
          <span className="truncate" title={section}>
            {section}
          </span>
        </Badge>
      )}
      {/* A section called "Coding" already says what the type label would. */}
      {type.toLowerCase() !== section.toLowerCase() && (
        <span className="text-[13px] text-ink-secondary">{type}</span>
      )}
      {flagged && (
        <Badge tone="warning">
          <Flag aria-hidden className="size-3" />
          Marked for review
        </Badge>
      )}
      <p className="ml-auto text-[13px] text-ink-secondary">
        <span className="font-medium text-ink">{marksLabel(question.marks)}</span>
        {negative && <> · {negative}</>}
      </p>
    </div>
  );
}
