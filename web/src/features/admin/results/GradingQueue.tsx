import { useMemo, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, CircleCheck, PenLine } from 'lucide-react';
import { Link } from 'react-router';
import type { ResultsResponse } from '../../../../../shared/types';
import { Markdown } from '../../../components/Markdown';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  LoadingArea,
  ProgressBar,
  useToast,
} from '../../../components/ui';
import { cn } from '../../../lib/cn';
import { errorMessage } from '../../../lib/forms';
import { formatNumber, formatScore, plural } from '../../../lib/format';
import { useGradeAnswer } from './attemptCache';
import { UnsavedMarksGuard, useDrafts } from './drafts';
import { MarkForm } from './MarkForm';
import { ModelAnswer, WrittenText } from './QuestionParts';
import { questionLabel } from './wording';
import { nextUnmarked, useWrittenAnswers, type WrittenAnswer } from './writtenAnswers';

/**
 * Marks all open written answers of a test one after the other, question by question: judging the same
 * question for every candidate in a row keeps the marks consistent.
 */
export function GradingQueue({ data, onClose }: { data: ResultsResponse; onClose: () => void }) {
  const { test, rows } = data;
  const { queue, failedPrograms, setMarks, progress, loading, failures, retry } = useWrittenAnswers(rows);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const drafts = useDrafts();
  const grade = useGradeAnswer(test.id);
  const toast = useToast();

  const open = queue.filter((answer) => answer.score === null).length;
  const marked = queue.length - open;
  const current =
    queue.find((answer) => answer.answerId === currentId) ??
    queue.find((answer) => answer.score === null) ??
    queue[0];
  const index = current ? queue.indexOf(current) : -1;
  const finished = !loading && failures.size === 0 && open === 0 && !reviewing;

  const go = (answer: WrittenAnswer | null | undefined) => {
    if (!answer) return;
    setCurrentId(answer.answerId);
    // The next answer starts at its beginning, not where the last one was scrolled to.
    document.getElementById(ANSWER_ID)?.scrollIntoView({ block: 'nearest' });
  };

  const header = (
    <div className="mb-5">
      <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onClose} className="mb-2 -ml-2.5">
        Back to results
      </Button>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <h2 className="text-lg font-semibold">Grade written answers</h2>
        {queue.length > 0 && (
          <p className="text-ink-secondary tabular-nums" role="status">
            {formatNumber(marked)} of {plural(queue.length, 'answer')} marked
            {loading && `, loading more (${progress.settled} of ${progress.total} candidates)`}
          </p>
        )}
      </div>
      {queue.length > 0 && (
        <ProgressBar
          label="Written answers marked"
          value={marked}
          max={queue.length}
          tone={open === 0 ? 'success' : 'accent'}
          className="mt-2"
        />
      )}
    </div>
  );

  const notes = (
    <>
      {failures.size > 0 && (
        <Alert
          tone="danger"
          className="mb-5"
          title={`Could not load the answers of ${plural(failures.size, 'candidate')}`}
          action={
            <Button size="sm" onClick={retry}>
              Try again
            </Button>
          }
        >
          {errorMessage([...failures.values()][0])}
        </Alert>
      )}
      {failedPrograms.length > 0 && (
        <Alert
          tone="warning"
          className="mb-5"
          title={`${plural(failedPrograms.length, 'program')} could not be graded automatically`}
        >
          Give the marks by hand in the report:{' '}
          {failedPrograms.slice(0, 5).map((program, i) => (
            <span key={`${program.attemptId}-${program.title}`}>
              {i > 0 && ', '}
              <Link
                to={`/admin/tests/${test.id}/attempts/${program.attemptId}`}
                className="text-accent-strong underline underline-offset-2"
              >
                {program.candidateName} ({program.title})
              </Link>
            </span>
          ))}
          {failedPrograms.length > 5 && ` and ${failedPrograms.length - 5} more`}
        </Alert>
      )}
    </>
  );

  if (!current || finished) {
    return (
      <>
        {header}
        {notes}
        {loading ? (
          <LoadingArea label="Loading the written answers" />
        ) : (
          failures.size === 0 && (
            <div className="rounded-lg border border-line bg-surface">
              <EmptyState
                icon={queue.length > 0 ? CircleCheck : PenLine}
                title={queue.length > 0 ? 'All written answers are marked' : 'No written answers to mark'}
                description={
                  queue.length > 0
                    ? `You went through ${plural(queue.length, 'answer')}. The scores of the candidates are up to date.`
                    : 'Every written answer submitted so far has marks.'
                }
                action={
                  <>
                    {queue.length > 0 && (
                      <Button onClick={() => setReviewing(true)}>Check the marks again</Button>
                    )}
                    <Button variant="primary" onClick={onClose} data-autofocus>
                      Back to results
                    </Button>
                  </>
                }
              />
            </div>
          )
        )}
      </>
    );
  }

  const { question } = current;
  const next = nextUnmarked(queue, current.answerId);
  const step = (offset: number) => go(queue[index + offset]);
  const onMarksKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Letters mean nothing in a number box, so they are free for moving around.
    const key = event.key.toLowerCase();
    if (key === 'n') step(1);
    else if (key === 'p') step(-1);
    else return;
    event.preventDefault();
  };

  return (
    <>
      <UnsavedMarksGuard drafts={drafts} />
      {header}
      {notes}
      <div className="grid grid-cols-[13rem_minmax(0,1fr)_20rem] items-start gap-6">
        <QuestionList queue={queue} currentQuestionId={question.id} onSelect={go} />

        <div className="min-w-0 space-y-4" id={ANSWER_ID}>
          <Card
            title={`Question ${current.questionNumber}`}
            actions={<Badge>{`${formatScore(question.marks)} marks`}</Badge>}
          >
            {question.title && <p className="mb-2 font-medium">{question.title}</p>}
            <Markdown>{question.body}</Markdown>
            <div className="mt-4">
              <ModelAnswer text={question.config.modelAnswer} />
            </div>
          </Card>
          <Card
            title={
              <Link
                to={`/admin/tests/${test.id}/attempts/${current.attemptId}`}
                title="Open the full report"
                className="rounded-sm hover:text-accent-strong hover:underline"
              >
                {current.candidate.name}
              </Link>
            }
            description={`Answer ${formatNumber(positionInQuestion(queue, current))} of ${formatNumber(
              queue.filter((answer) => answer.question.id === question.id).length,
            )} to this question`}
            actions={
              current.score !== null && (
                <Badge tone="success">{`Marked: ${formatScore(current.score)} of ${formatScore(question.marks)}`}</Badge>
              )
            }
          >
            <WrittenText
              text={current.text}
              maxWords={question.config.maxWords}
              timeSpentMs={current.timeSpentMs}
            />
          </Card>
        </div>

        <div className="sticky top-20">
          <Card>
            <MarkForm
              key={current.answerId}
              autoFocus
              maxScore={question.marks}
              stored={{ score: current.score, comment: current.comment }}
              draft={drafts.get(current.answerId)}
              onDraftChange={(draft) => drafts.set(current.answerId, draft)}
              onMarksKeyDown={onMarksKeyDown}
              nextLabel={next ? 'Save and next' : loading ? null : 'Save and finish'}
              saveLabel="Save"
              onSave={async (marks, mode) => {
                const result = await grade.mutateAsync({ answerId: current.answerId, ...marks });
                drafts.set(current.answerId, null);
                setMarks(current.attemptId, result.answer);
                if (mode === 'stay') toast.success(`Marks saved for ${current.candidate.name}`);
                else if (next) go(next);
                else setReviewing(false);
              }}
            />
            <div className="mt-4 flex items-center gap-2 border-t border-line pt-4">
              <Button size="sm" disabled={index <= 0} onClick={() => step(-1)}>
                Previous
              </Button>
              <Button size="sm" disabled={index >= queue.length - 1} onClick={() => step(1)}>
                {current.score === null ? 'Skip' : 'Next'}
              </Button>
              <span className="ml-auto text-[13px] text-ink-muted tabular-nums">
                {formatNumber(index + 1)} / {formatNumber(queue.length)}
              </span>
            </div>
            <p className="mt-3 text-[13px] text-ink-muted">
              In the marks box: <Key>Enter</Key> saves and moves on, <Key>N</Key> next, <Key>P</Key> previous.
              In the comment: <Key>Ctrl</Key> <Key>Enter</Key>.
            </p>
          </Card>
        </div>
      </div>
    </>
  );
}

const ANSWER_ID = 'answer-to-mark';

function positionInQuestion(queue: readonly WrittenAnswer[], current: WrittenAnswer): number {
  return queue.filter((answer) => answer.question.id === current.question.id).indexOf(current) + 1;
}

function Key({ children }: { children: string }) {
  return (
    <kbd className="rounded border border-line-strong bg-subtle px-1 font-sans text-xs text-ink-secondary">
      {children}
    </kbd>
  );
}

function QuestionList({
  queue,
  currentQuestionId,
  onSelect,
}: {
  queue: readonly WrittenAnswer[];
  currentQuestionId: number;
  onSelect: (answer: WrittenAnswer) => void;
}) {
  const groups = useMemo(() => {
    const byQuestion = new Map<number, WrittenAnswer[]>();
    for (const answer of queue) {
      const group = byQuestion.get(answer.question.id);
      if (group) group.push(answer);
      else byQuestion.set(answer.question.id, [answer]);
    }
    return [...byQuestion.values()];
  }, [queue]);

  return (
    <nav
      aria-label="Questions to mark"
      className="sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto p-0.5"
    >
      <ul className="space-y-1">
        {groups.map((group) => {
          const first = group[0]!;
          const marked = group.filter((answer) => answer.score !== null).length;
          const isCurrent = first.question.id === currentQuestionId;
          return (
            <li key={first.question.id}>
              <button
                type="button"
                aria-current={isCurrent || undefined}
                onClick={() => onSelect(group.find((answer) => answer.score === null) ?? first)}
                className={cn(
                  'block w-full rounded-lg border px-3 py-2 text-left',
                  isCurrent ? 'border-accent-line bg-accent-soft' : 'border-transparent hover:bg-subtle',
                )}
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">Question {first.questionNumber}</span>
                  <span className="text-xs text-ink-secondary tabular-nums">
                    {marked}/{group.length}
                    <span className="sr-only"> marked</span>
                  </span>
                </span>
                <span className="mt-0.5 line-clamp-2 text-[13px] text-ink-secondary">
                  {questionLabel(first.question)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
