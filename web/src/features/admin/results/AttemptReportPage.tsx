import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, EllipsisVertical } from 'lucide-react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { QUESTION_TYPES, SUBMIT_REASON_LABELS } from '../../../../../shared/constants';
import type { AnswerReview, AttemptReport, ResultRow } from '../../../../../shared/types';
import {
  Alert,
  Button,
  Card,
  DropdownMenu,
  EmptyState,
  ErrorState,
  LoadingArea,
  PageHeader,
  StatGrid,
  StatTile,
  Tabs,
  useToast,
} from '../../../components/ui';
import { isApiError } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { errorMessage } from '../../../lib/forms';
import {
  formatDateTime,
  formatDuration,
  formatPercent,
  formatScore,
  formatTime,
  plural,
} from '../../../lib/format';
import { AttemptMenuItems, useAttemptActions } from './AttemptActions';
import { attemptReportOptions, reportRefresh, useGradeAnswer, useResults } from './attemptCache';
import { ClockOffsetContext, Connection, TimeLeft } from './clock';
import { UnsavedMarksGuard, useDrafts } from './drafts';
import { EventTimeline } from './EventTimeline';
import { IntegrityCard } from './IntegrityCard';
import { attemptOrder, listSearch, parseListState } from './listState';
import type { SaveMode } from './MarkForm';
import { needsMarks, questionAnchor, QuestionReview } from './QuestionReview';
import { AttemptStatusBadge, ResultBadge } from './ResultsTable';
import { questionLabel, TYPE_LABELS } from './wording';

export default function AttemptReportPage() {
  const params = useParams();
  const testId = Number(params.testId);
  const attemptId = Number(params.attemptId);
  const [search] = useSearchParams();
  const list = useMemo(() => parseListState(search), [search]);
  const back = { to: `/admin/tests/${testId}/results${listSearch(list)}`, label: 'Results' };

  const query = useQuery({
    ...attemptReportOptions(attemptId),
    refetchInterval: (q) => reportRefresh(q.state.data),
  });
  const neighbours = useNeighbours(testId, attemptId);

  if (!query.data) {
    if (query.isError) {
      return (
        <>
          <PageHeader title="Candidate report" back={back} />
          {isApiError(query.error, 'not_found') ? (
            <EmptyState
              title="This attempt does not exist"
              description="It was probably reset by an admin. The candidate may have started a new attempt since; look for them in the results."
              action={<Button to={back.to}>Back to results</Button>}
            />
          ) : (
            <ErrorState
              title="Could not load the report"
              error={query.error}
              onRetry={() => query.refetch()}
            />
          )}
        </>
      );
    }
    return (
      <>
        <PageHeader title={neighbours.current?.candidate.name ?? 'Candidate report'} back={back} />
        <LoadingArea label="Loading the report" />
      </>
    );
  }
  if (query.data.test.id !== testId) {
    return <Navigate to={`/admin/tests/${query.data.test.id}/attempts/${attemptId}`} replace />;
  }

  return (
    <ClockOffsetContext value={query.data.serverNow - query.dataUpdatedAt}>
      <Report
        key={attemptId}
        report={query.data}
        back={back}
        search={listSearch(list)}
        neighbours={neighbours}
        staleNotice={
          query.isError && (
            <Alert
              tone="warning"
              role="status"
              className="mb-6"
              title={`Could not refresh. This is the report from ${formatTime(query.dataUpdatedAt)}.`}
              action={
                <Button size="sm" loading={query.isFetching} onClick={() => query.refetch()}>
                  Try again
                </Button>
              }
            >
              {errorMessage(query.error)}
            </Alert>
          )
        }
      />
    </ClockOffsetContext>
  );
}

interface Neighbours {
  current: ResultRow | undefined;
  previous: ResultRow | undefined;
  next: ResultRow | undefined;
  /** The first candidate after this one whose answers wait for marks, starting over from the top. */
  nextToMark: ResultRow | undefined;
  position: { index: number; total: number } | null;
}

/**
 * The list the admin came from. Its order is fixed when the first report opens: marking an answer changes
 * scores and grading states, and the next candidate must not depend on that.
 */
function useNeighbours(testId: number, attemptId: number): Neighbours {
  const [search] = useSearchParams();
  const rows = useResults(testId, { live: false }).data?.rows;
  const [order, setOrder] = useState<number[] | null>(null);
  if (rows && !order?.includes(attemptId)) {
    const next = attemptOrder(rows, parseListState(search), attemptId);
    // An attempt that is not in the results at all has no neighbours; do not look again on every render.
    if (next.includes(attemptId)) setOrder(next);
  }

  return useMemo(() => {
    const byAttempt = new Map(rows?.flatMap((row) => (row.attempt ? [[row.attempt.id, row] as const] : [])));
    // Attempts reset in the meantime are skipped.
    const ids = (order ?? []).filter((id) => byAttempt.has(id));
    const index = ids.indexOf(attemptId);
    const at = (i: number) => (index < 0 ? undefined : byAttempt.get(ids[i] ?? -1));
    const waiting = (id: number) => byAttempt.get(id)?.attempt?.gradingStatus === 'needs_review';
    const toMark = [...ids.slice(index + 1), ...ids.slice(0, Math.max(0, index))].find(
      (id) => waiting(id) && byAttempt.get(id)?.attempt?.status === 'submitted',
    );
    return {
      current: byAttempt.get(attemptId),
      previous: at(index - 1),
      next: at(index + 1),
      nextToMark: toMark === undefined ? undefined : byAttempt.get(toMark),
      position: index < 0 ? null : { index, total: ids.length },
    };
  }, [rows, order, attemptId]);
}

type ReportTab = 'questions' | 'timeline';

function Report({
  report,
  back,
  search,
  neighbours,
  staleNotice,
}: {
  report: AttemptReport;
  back: { to: string; label: string };
  search: string;
  neighbours: Neighbours;
  staleNotice: ReactNode;
}) {
  const { test, candidate, attempt, answers, events } = report;
  const submitted = attempt.status === 'submitted';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<ReportTab>('questions');
  const drafts = useDrafts();
  const actions = useAttemptActions(test, () => {
    drafts.clear();
    void navigate(back.to);
  });

  const reportPath = (row: ResultRow | undefined) =>
    row?.attempt ? `/admin/tests/${test.id}/attempts/${row.attempt.id}${search}` : null;
  const { previous, next, position } = neighbours;

  // The next report is usually opened within seconds; have it ready.
  const nextAttemptId = next?.attempt?.id;
  useEffect(() => {
    if (nextAttemptId !== undefined) void queryClient.prefetchQuery(attemptReportOptions(nextAttemptId));
  }, [nextAttemptId, queryClient]);

  const showQuestion = (questionId: number, focus: 'question' | 'marks' = 'question') => {
    setTab('questions');
    // After the tab has switched and the question is on the page.
    requestAnimationFrame(() => {
      const section = document.getElementById(questionAnchor(questionId));
      section?.scrollIntoView({ block: 'start' });
      const target = focus === 'marks' ? section?.querySelector<HTMLElement>('input[type="number"]') : null;
      (target ?? section)?.focus({ preventScroll: true });
    });
  };

  return (
    <>
      <UnsavedMarksGuard drafts={drafts} />
      <PageHeader
        title={candidate.name}
        documentTitle={`${candidate.name} – ${test.title}`}
        back={back}
        meta={<AttemptStatusBadge attempt={attempt} />}
        description={
          <span className="break-words">
            {[candidate.email, candidate.rollNumber, candidate.college, candidate.branch, candidate.phone]
              .filter(Boolean)
              .join(' · ')}
          </span>
        }
        actions={
          <>
            {position && (
              <nav aria-label="Candidates in the list" className="flex items-center gap-2">
                <span className="mr-1 text-[13px] text-ink-muted tabular-nums">
                  {position.index + 1} of {position.total}
                </span>
                <NeighbourButton direction="previous" row={previous} to={reportPath(previous)} />
                <NeighbourButton direction="next" row={next} to={reportPath(next)} />
              </nav>
            )}
            <DropdownMenu align="end" trigger={<Button icon={EllipsisVertical}>Actions</Button>}>
              <AttemptMenuItems candidate={candidate} attempt={attempt} onAction={actions.open} />
            </DropdownMenu>
          </>
        }
      />
      {staleNotice}
      {!submitted && (
        <Alert
          className="mb-6"
          title={
            <span className="flex flex-wrap gap-x-4">
              <TimeLeft attempt={attempt} />
              <Connection attempt={attempt} />
            </span>
          }
        >
          {candidate.name} is taking the test. This page refreshes every few seconds. Scores appear and marks
          can be given after the test is submitted.
        </Alert>
      )}

      <Figures report={report} />
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <AttemptCard report={report} />
        <IntegrityCard report={report} />
      </div>

      <Tabs<ReportTab>
        label="Report"
        className="mt-8"
        value={tab}
        onValueChange={setTab}
        tabs={[
          {
            value: 'questions',
            label: 'Questions',
            count: answers.length,
            panel: (
              <Questions
                report={report}
                drafts={drafts}
                nextCandidate={neighbours.nextToMark}
                onShowQuestion={showQuestion}
                onNextCandidate={(row) => {
                  const path = reportPath(row);
                  if (path) void navigate(`${path}${path.includes('?') ? '&' : '?'}mark=1`);
                }}
              />
            ),
          },
          {
            value: 'timeline',
            label: 'Event timeline',
            count: events.length,
            panel: <EventTimeline report={report} onOpenQuestion={showQuestion} />,
          },
        ]}
      />
      {actions.dialog}
    </>
  );
}

function NeighbourButton({
  direction,
  row,
  to,
}: {
  direction: 'previous' | 'next';
  row: ResultRow | undefined;
  to: string | null;
}) {
  const label = direction === 'previous' ? 'Previous' : 'Next';
  const content = (
    <>
      {direction === 'previous' && <ChevronLeft aria-hidden className="size-4" />}
      {label}
      {direction === 'next' && <ChevronRight aria-hidden className="size-4" />}
    </>
  );
  if (!to || !row) return <Button disabled>{content}</Button>;
  return (
    <Button
      to={to}
      title={`${label}: ${row.candidate.name}`}
      aria-label={`${label} candidate: ${row.candidate.name}`}
    >
      {content}
    </Button>
  );
}

// ───────────────────────────── summary ─────────────────────────────

function Figures({ report: { attempt, test } }: { report: AttemptReport }) {
  const submitted = attempt.status === 'submitted';
  const soFar = submitted && attempt.gradingStatus !== 'complete';
  return (
    <StatGrid>
      <StatTile
        label={soFar ? 'Score so far' : 'Score'}
        value={
          submitted ? (
            <>
              {formatScore(attempt.score)}
              <span className="text-base font-normal text-ink-secondary">
                {' '}
                / {formatScore(attempt.maxScore)}
              </span>
            </>
          ) : (
            '–'
          )
        }
        detail={
          !submitted
            ? 'After submission'
            : soFar
              ? attempt.gradingStatus === 'pending'
                ? 'Code is still being graded'
                : 'Some answers need marks'
              : 'Fully graded'
        }
      />
      <StatTile label="Percent" value={submitted ? formatPercent(attempt.percent) : '–'} />
      <StatTile
        label="Result"
        value={
          <span className="inline-flex h-8 items-center">
            {test.passPercent === null ? '–' : <ResultBadge attempt={attempt} />}
          </span>
        }
        detail={
          test.passPercent === null ? 'No pass mark set' : `${formatPercent(test.passPercent)} needed to pass`
        }
      />
      <StatTile
        label="Answered"
        value={
          <>
            {attempt.answeredCount}
            <span className="text-base font-normal text-ink-secondary"> / {attempt.questionCount}</span>
          </>
        }
        detail="questions"
      />
      <StatTile
        label="Time taken"
        value={formatDuration(attempt.timeTakenMs)}
        detail={`of ${formatDuration(test.durationMinutes * 60_000 + attempt.extraTimeMs)}`}
      />
      <StatTile
        label="Violations"
        value={attempt.violationCount}
        detail={`${formatDuration(attempt.awayMs)} away`}
      />
    </StatGrid>
  );
}

function AttemptCard({ report: { attempt, test } }: { report: AttemptReport }) {
  const submitted = attempt.status === 'submitted';
  const info = attempt.clientInfo;
  const byType = QUESTION_TYPES.filter((type) => attempt.scoreByType[type].max > 0);
  const facts: [string, ReactNode][] = [
    ['Started', formatDateTime(attempt.startedAt)],
    submitted
      ? ['Submitted', formatDateTime(attempt.submittedAt)]
      : ['Ends at the latest', formatDateTime(attempt.deadlineAt)],
    ['How it ended', attempt.submitReason ? SUBMIT_REASON_LABELS[attempt.submitReason] : 'Not finished yet'],
    [
      'Time allowed',
      `${plural(test.durationMinutes, 'minute')}${
        attempt.extraTimeMs > 0
          ? `, plus ${plural(Math.round(attempt.extraTimeMs / 60_000), 'extra minute')}`
          : ''
      }`,
    ],
  ];
  if (submitted) {
    for (const type of byType) {
      const { score, max } = attempt.scoreByType[type];
      facts.push([`${TYPE_LABELS[type]} questions`, `${formatScore(score)} of ${formatScore(max)}`]);
    }
  }
  facts.push(['IP address', attempt.ip ?? 'Not recorded'], ['Browser', attempt.browser || 'Not recorded']);
  if (info) {
    facts.push(
      ['Screen', `${info.screenWidth} × ${info.screenHeight} pixels`],
      ['Time zone', info.timeZone || 'Not recorded'],
    );
  }
  return (
    <Card title="Attempt">
      <dl className="grid grid-cols-[10rem_minmax(0,1fr)] gap-x-4 gap-y-2.5">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-secondary">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

// ───────────────────────────── questions ─────────────────────────────

function Questions({
  report,
  drafts,
  nextCandidate,
  onShowQuestion,
  onNextCandidate,
}: {
  report: AttemptReport;
  drafts: ReturnType<typeof useDrafts>;
  nextCandidate: ResultRow | undefined;
  onShowQuestion: (questionId: number, focus?: 'question' | 'marks') => void;
  onNextCandidate: (row: ResultRow) => void;
}) {
  const { answers, attempt, candidate, test } = report;
  const submitted = attempt.status === 'submitted';
  const { shuffleQuestions, shuffleOptions } = test.settings;
  const grade = useGradeAnswer(test.id);
  const toast = useToast();
  const [search, setSearch] = useSearchParams();

  const openAfter = (answer: AnswerReview): AnswerReview | undefined => {
    const index = answers.indexOf(answer);
    return [...answers.slice(index + 1), ...answers.slice(0, index)].find(needsMarks);
  };

  // Arrived through "Save and open the next candidate": continue at the first answer without marks.
  const arrivedToMark = search.has('mark');
  useEffect(() => {
    if (!arrivedToMark) return;
    const first = answers.find(needsMarks);
    if (first) onShowQuestion(first.question.id, 'marks');
    setSearch(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete('mark');
        return next;
      },
      // Without the second option the router scrolls back to the top of the page.
      { replace: true, preventScrollReset: true },
    );
  });

  const save = async (
    answer: AnswerReview,
    marks: { score: number | null; comment: string },
    mode: SaveMode,
  ) => {
    const following = openAfter(answer);
    try {
      await grade.mutateAsync({ answerId: answer.answerId, ...marks });
    } catch (error) {
      // Marks are cleared from a confirmation, which has no form left to show the reason in.
      if (marks.score === null)
        toast.error('Could not change the score', { description: errorMessage(error) });
      throw error;
    }
    drafts.set(answer.answerId, null);
    if (mode === 'next' && following) return onShowQuestion(following.question.id, 'marks');
    if (mode === 'next' && nextCandidate) return onNextCandidate(nextCandidate);
    toast.success(marks.score === null ? 'Marks removed' : 'Marks saved', {
      description: `Question ${answers.indexOf(answer) + 1} of ${candidate.name}`,
    });
  };

  const nextLabel = (answer: AnswerReview): string | null => {
    if (openAfter(answer)) return 'Save and go to next';
    return nextCandidate ? 'Save and open next candidate' : null;
  };

  return (
    <div className="grid grid-cols-[13rem_minmax(0,1fr)] items-start gap-6">
      <nav aria-label="Questions" className="sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto p-0.5">
        <ol className="space-y-0.5">
          {answers.map((answer, index) => (
            <li key={answer.answerId}>
              <button
                type="button"
                title={questionLabel(answer.question)}
                onClick={() => onShowQuestion(answer.question.id)}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-subtle"
              >
                <span className="w-5 shrink-0 text-ink-muted tabular-nums">{index + 1}</span>
                <span className="min-w-0 flex-1 truncate">{questionLabel(answer.question)}</span>
                <NavState answer={answer} submitted={submitted} />
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div className="min-w-0 space-y-4">
        {(shuffleQuestions || shuffleOptions) && (
          <p className="text-[13px] text-ink-muted">
            Shown in the order of the test. This candidate saw the{' '}
            {[shuffleQuestions && 'questions', shuffleOptions && 'options'].filter(Boolean).join(' and the ')}{' '}
            in a shuffled order.
          </p>
        )}
        {answers.map((answer, index) => (
          <QuestionReview
            key={answer.answerId}
            number={index + 1}
            answer={answer}
            submitted={submitted}
            drafts={drafts}
            nextLabel={nextLabel(answer)}
            onSave={save}
          />
        ))}
      </div>
    </div>
  );
}

function NavState({ answer, submitted }: { answer: AnswerReview; submitted: boolean }) {
  const text = !submitted
    ? answer.answered
      ? 'Answered'
      : ''
    : answer.score === null
      ? answer.gradingPending
        ? 'Grading'
        : 'To mark'
      : `${formatScore(answer.score)}/${formatScore(answer.maxScore)}`;
  return (
    <span
      className={cn(
        'shrink-0 text-xs tabular-nums',
        submitted && answer.score === null && !answer.gradingPending
          ? 'font-medium text-warning-ink'
          : 'text-ink-muted',
      )}
    >
      {text}
    </span>
  );
}
