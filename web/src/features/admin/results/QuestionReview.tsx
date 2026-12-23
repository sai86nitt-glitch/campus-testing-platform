import { useState, type ReactNode } from 'react';
import { Check, CircleCheck, CircleX, X } from 'lucide-react';
import type { AnswerReview, McqQuestion } from '../../../../../shared/types';
import { CodeEditor } from '../../../components/CodeEditor';
import { Markdown } from '../../../components/Markdown';
import { Alert, Badge, Button, Spinner, useConfirm } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import { formatDateTime, formatDuration, formatScore, optionLetter } from '../../../lib/format';
import type { Drafts } from './drafts';
import { MarkForm, type SaveMode } from './MarkForm';
import { Disclosure, ModelAnswer, WrittenText } from './QuestionParts';
import { TestCaseResults } from './TestCaseResults';
import { questionLabel, TYPE_LABELS } from './wording';

export const questionAnchor = (questionId: number) => `question-${questionId}`;

/** A written answer, or a program the grader gave up on, that only a person can mark. */
export function needsMarks(answer: AnswerReview): boolean {
  return answer.answered && answer.score === null && !answer.gradingPending && answer.question.type !== 'mcq';
}

export interface QuestionReviewProps {
  number: number;
  answer: AnswerReview;
  /** Marks can only be given once the attempt is submitted. */
  submitted: boolean;
  drafts: Drafts;
  /** Null when nothing is left to mark after this answer. */
  nextLabel: string | null;
  onSave: (
    answer: AnswerReview,
    marks: { score: number | null; comment: string },
    mode: SaveMode,
  ) => Promise<unknown>;
}

/** One question of the candidate report: what was asked, what was answered, what it scored and why. */
export function QuestionReview({
  number,
  answer,
  submitted,
  drafts,
  nextLabel,
  onSave,
}: QuestionReviewProps) {
  const { question } = answer;
  const type = TYPE_LABELS[question.type];
  const facts = [
    // A section is often simply called "Coding".
    question.section.toLowerCase() !== type.toLowerCase() && question.section,
    type,
    `${formatDuration(answer.timeSpentMs)} spent`,
    answer.flagged && 'Marked for review by the candidate',
  ].filter(Boolean);
  return (
    <section
      id={questionAnchor(question.id)}
      aria-label={`Question ${number}`}
      // Below the sticky bar when jumped to; focusable so that the keyboard continues from here.
      tabIndex={-1}
      className="scroll-mt-20 rounded-lg border border-line bg-surface outline-none"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <h3 className="font-semibold break-words">
            Question {number}
            {question.title && <span>: {question.title}</span>}
          </h3>
          <p className="mt-0.5 text-[13px] text-ink-muted">{facts.join(' · ')}</p>
        </div>
        <ScoreLine answer={answer} submitted={submitted} />
      </header>
      <div className="space-y-5 p-5">
        {question.type === 'coding' ? (
          <Disclosure label="Problem statement">
            <Markdown>{question.body}</Markdown>
          </Disclosure>
        ) : (
          <Markdown>{question.body}</Markdown>
        )}
        <Response answer={answer} submitted={submitted} />
        {submitted && <Marking answer={answer} drafts={drafts} nextLabel={nextLabel} onSave={onSave} />}
      </div>
    </section>
  );
}

function ScoreLine({ answer, submitted }: { answer: AnswerReview; submitted: boolean }) {
  if (!submitted)
    return (
      <Badge tone="neutral">{answer.answered ? 'Answered' : answer.visited ? 'Opened' : 'Not opened'}</Badge>
    );
  if (answer.score === null)
    return answer.gradingPending ? (
      <span className="inline-flex items-center gap-2 text-[13px] text-ink-secondary">
        <Spinner className="size-3.5" />
        Being graded
      </span>
    ) : (
      <Badge tone="warning">Needs marks</Badge>
    );
  return (
    <div className="flex items-center gap-2">
      {answer.isManual && answer.question.type !== 'subjective' && <Badge>Set by hand</Badge>}
      <span className="whitespace-nowrap tabular-nums">
        <span className="text-base font-semibold">{formatScore(answer.score)}</span>
        <span className="text-ink-secondary"> / {formatScore(answer.maxScore)}</span>
      </span>
    </div>
  );
}

// ───────────────────────────── the answer ─────────────────────────────

function Response({ answer, submitted }: { answer: AnswerReview; submitted: boolean }) {
  const { question, response } = answer;
  switch (question.type) {
    case 'mcq':
      return (
        <McqOptions
          question={question}
          selected={response?.type === 'mcq' ? response.selectedOptionIds : []}
          noAnswer={!answer.answered && <NoAnswer answer={answer} submitted={submitted} />}
        />
      );
    case 'subjective':
      return (
        <>
          {response?.type === 'subjective' && answer.answered ? (
            <div>
              <h4 className="mb-1.5 text-[13px] font-medium text-ink-secondary">Answer</h4>
              <WrittenText text={response.text} maxWords={question.config.maxWords} />
            </div>
          ) : (
            <NoAnswer answer={answer} submitted={submitted} />
          )}
          <ModelAnswer text={question.config.modelAnswer} />
        </>
      );
    case 'coding': {
      const code = response?.type === 'coding' ? response.code : '';
      return (
        <>
          {!answer.answered && <NoAnswer answer={answer} submitted={submitted} />}
          {answer.answered && (
            <div>
              <h4 className="mb-1.5 text-[13px] font-medium text-ink-secondary">
                {submitted ? 'Submitted code' : 'Code so far'}
              </h4>
              <CodeEditor
                key={answer.answerId}
                value={code}
                readOnly
                minHeight="4rem"
                maxHeight="28rem"
                ariaLabel={`Code for ${questionLabel(question)}`}
              />
            </div>
          )}
          {answer.gradingPending && (
            <p role="status" className="flex items-center gap-2 text-ink-secondary">
              <Spinner />
              The code is waiting for its test run. The result appears here by itself.
            </p>
          )}
          {answer.grading?.error && (
            <Alert tone="warning" title="This program could not be graded automatically">
              The grader failed three times. Read the code and give the marks by hand below, or use
              &ldquo;Re-grade&rdquo; on the results page to try again.
            </Alert>
          )}
          {answer.grading && answer.grading.cases.length > 0 && !answer.gradingPending && (
            <TestCaseResults question={question} grading={answer.grading} />
          )}
          {question.config.referenceSolution.trim() !== '' && (
            <Disclosure label="Reference solution">
              <CodeEditor
                value={question.config.referenceSolution}
                readOnly
                minHeight="4rem"
                maxHeight="28rem"
                ariaLabel={`Reference solution for ${questionLabel(question)}`}
              />
            </Disclosure>
          )}
        </>
      );
    }
  }
}

function NoAnswer({ answer, submitted }: { answer: AnswerReview; submitted: boolean }) {
  const yet = submitted ? '' : ' yet';
  const starterOnly =
    answer.response?.type === 'coding' && answer.response.code.trim() !== '' && !answer.answered;
  return (
    <p className="text-ink-muted">
      {starterOnly
        ? `No answer${yet}. The candidate left the starter code unchanged.`
        : answer.visited
          ? `No answer${yet}. The candidate opened the question but left it empty.`
          : `No answer${yet}. The candidate ${submitted ? 'never opened' : 'has not opened'} this question.`}
    </p>
  );
}

function McqOptions({
  question,
  selected,
  noAnswer,
}: {
  question: McqQuestion;
  selected: readonly string[];
  noAnswer: ReactNode;
}) {
  const { options, correctOptionIds, multiSelect } = question.config;
  return (
    <div>
      {multiSelect && <p className="mb-2 text-[13px] text-ink-muted">More than one option can be correct.</p>}
      <ul className="space-y-2">
        {options.map((option, index) => {
          const chosen = selected.includes(option.id);
          const correct = correctOptionIds.includes(option.id);
          return (
            <li
              key={option.id}
              className={cn(
                'flex items-start gap-3 rounded-lg border px-3.5 py-2.5',
                correct
                  ? 'border-success-line bg-success-soft'
                  : chosen
                    ? 'border-danger-line bg-danger-soft'
                    : 'border-line',
              )}
            >
              <span className="w-4 shrink-0 font-medium text-ink-secondary">{optionLetter(index)}</span>
              {/* Plain text, as in the exam. */}
              <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{option.text}</span>
              {chosen && <Mark good={correct}>{correct ? 'Chosen, correct' : 'Chosen, wrong'}</Mark>}
              {!chosen && correct && (
                <span className="inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-success-ink">
                  <Check aria-hidden className="size-4" />
                  Correct answer
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {noAnswer && <div className="mt-3">{noAnswer}</div>}
      {question.explanation.trim() !== '' && (
        <div className="mt-3">
          <Disclosure label="Explanation">
            <p className="max-w-[75ch] break-words whitespace-pre-wrap">{question.explanation}</p>
          </Disclosure>
        </div>
      )}
    </div>
  );
}

function Mark({ good, children }: { good: boolean; children: ReactNode }) {
  const Icon = good ? CircleCheck : CircleX;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 text-[13px] font-medium',
        good ? 'text-success-ink' : 'text-danger-ink',
      )}
    >
      <Icon aria-hidden className="size-4" />
      {children}
    </span>
  );
}

// ───────────────────────────── marks ─────────────────────────────

function Marking({
  answer,
  drafts,
  nextLabel,
  onSave,
}: Pick<QuestionReviewProps, 'answer' | 'drafts' | 'nextLabel' | 'onSave'>) {
  const [opened, setOpened] = useState(false);
  const confirm = useConfirm();
  const { answerId, question, isManual, autoScore, answered } = answer;
  const draft = drafts.get(answerId);
  const written = question.type === 'subjective' && answered;
  // Written answers always show their form. Everything else has an automatic score that is rarely changed.
  const showForm = written || needsMarks(answer) || opened || draft !== null;

  const clear = async () => {
    const ok = await confirm({
      title: written ? 'Remove the marks?' : 'Use the automatic score again?',
      message: written
        ? `The ${formatScore(answer.score)} marks and the comment are deleted, and the answer waits for marks again.`
        : autoScore === null
          ? 'The marks given by hand and the comment are deleted. There is no automatic score for this answer yet.'
          : `The score goes from ${formatScore(answer.score)} back to ${formatScore(autoScore)}, and the comment is deleted.`,
      confirmLabel: written ? 'Remove marks' : 'Use automatic score',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await onSave(answer, { score: null, comment: '' }, 'stay');
      setOpened(false);
    } catch {
      // onSave has already shown why.
    }
  };

  return (
    <div className="border-t border-line pt-5">
      {isManual && (
        <p className="mb-3 text-[13px] text-ink-secondary">
          {written ? 'Marked' : 'Score set'} by {answer.gradedByName ?? 'an admin'}
          {answer.gradedAt !== null && ` on ${formatDateTime(answer.gradedAt)}`}.
          {!written && autoScore !== null && ` The automatic score was ${formatScore(autoScore)}.`}
          {!showForm && answer.graderComment && (
            <span className="mt-1 block whitespace-pre-wrap text-ink">Comment: {answer.graderComment}</span>
          )}
        </p>
      )}
      {showForm ? (
        <div className="max-w-xl">
          <MarkForm
            maxScore={answer.maxScore}
            stored={{ score: isManual || written ? answer.score : null, comment: answer.graderComment }}
            draft={draft}
            onDraftChange={(next) => drafts.set(answerId, next)}
            nextLabel={needsMarks(answer) ? nextLabel : null}
            saveLabel={written ? 'Save marks' : 'Save score'}
            autoFocus={opened}
            onCancel={opened || (!written && !needsMarks(answer)) ? () => setOpened(false) : undefined}
            onSave={async (marks, mode) => {
              await onSave(answer, marks, mode);
              setOpened(false);
            }}
          />
        </div>
      ) : (
        <Button size="sm" onClick={() => setOpened(true)}>
          {isManual ? 'Edit score and comment' : 'Change score'}
        </Button>
      )}
      {isManual && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void clear()}
          className={showForm ? 'mt-2 -ml-2.5' : 'ml-2'}
        >
          {written ? 'Remove marks' : 'Use automatic score'}
        </Button>
      )}
    </div>
  );
}
