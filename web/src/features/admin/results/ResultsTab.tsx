import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ListFilter, PenLine, Users } from 'lucide-react';
import { useParams, useSearchParams } from 'react-router';
import { QUESTION_TYPES } from '../../../../../shared/constants';
import type { ResultsResponse } from '../../../../../shared/types';
import {
  Alert,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingArea,
  Select,
  StatGrid,
  StatTile,
  type SelectOption,
} from '../../../components/ui';
import { errorMessage } from '../../../lib/forms';
import { formatNumber, formatPercent, formatTime, plural } from '../../../lib/format';
import { useAttemptActions } from './AttemptActions';
import { resultsRefresh, useResults } from './attemptCache';
import { ClockOffsetContext } from './clock';
import { DownloadReportButton } from './DownloadReportButton';
import { GradingQueue } from './GradingQueue';
import {
  DEFAULT_LIST,
  hasFilters,
  listRows,
  listSearch,
  nextSort,
  parseListState,
  withListState,
  type GradingFilter,
  type IntegrityFilter,
  type ListState,
  type ResultFilter,
  type StatusFilter,
} from './listState';
import { Pagination } from './Pagination';
import { RegradeButton } from './RegradeButton';
import { ResultsTable } from './ResultsTable';

export const PAGE_SIZE = 100;
const SEARCH_DELAY_MS = 250;

export default function ResultsTab() {
  const testId = Number(useParams().testId);
  const [params, setParams] = useSearchParams();
  const grading = params.get('view') === 'grading';
  const query = useResults(testId, { live: true });

  if (!query.data) {
    return query.isError ? (
      <ErrorState title="Could not load the results" error={query.error} onRetry={() => query.refetch()} />
    ) : (
      <LoadingArea label="Loading results" />
    );
  }

  const setGrading = (on: boolean) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      if (on) next.set('view', 'grading');
      else next.delete('view');
      return next;
    });

  return (
    <ClockOffsetContext value={query.data.serverNow - query.dataUpdatedAt}>
      {query.isError && (
        <Alert
          tone="warning"
          role="status"
          title={`Could not refresh. These are the results from ${formatTime(query.dataUpdatedAt)}.`}
          action={
            <Button size="sm" loading={query.isFetching} onClick={() => query.refetch()}>
              Try again
            </Button>
          }
          className="mb-6"
        >
          {errorMessage(query.error)}
        </Alert>
      )}
      {grading ? (
        <GradingQueue data={query.data} onClose={() => setGrading(false)} />
      ) : (
        <ResultsList data={query.data} updatedAt={query.dataUpdatedAt} onGrade={() => setGrading(true)} />
      )}
    </ClockOffsetContext>
  );
}

function ResultsList({
  data,
  updatedAt,
  onGrade,
}: {
  data: ResultsResponse;
  updatedAt: number;
  onGrade: () => void;
}) {
  const { test, rows, stats } = data;
  const [params, setParams] = useSearchParams();
  const state = useMemo(() => parseListState(params), [params]);
  const update = (change: Partial<ListState>) =>
    setParams((old) => withListState(old, { ...parseListState(old), page: 1, ...change }), {
      replace: true,
      preventScrollReset: true,
    });

  const [text, setText] = useSearchText(state.q, (q) => update({ q }));
  // The list may lag behind the typing; the text box must not.
  const deferredState = useDeferredValue(state);
  const visible = useMemo(() => listRows(rows, deferredState), [rows, deferredState]);
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const page = Math.min(state.page, pages);
  const shown = useMemo(() => visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [visible, page]);

  const types = useMemo(
    () => QUESTION_TYPES.filter((type) => test.questionCounts[type] > 0),
    [test.questionCounts],
  );
  const actions = useAttemptActions(test);

  // Written answers can wait for marks while the code of the same attempt is still being graded.
  const toGrade =
    test.questionCounts.subjective > 0 &&
    rows.some(({ attempt }) => attempt?.status === 'submitted' && attempt.gradingStatus !== 'complete');

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="No candidates yet"
        description="Results appear here as soon as candidates are registered. Add candidates or share the test link first."
        action={
          <Button variant="primary" to={`/admin/tests/${test.id}/candidates`}>
            Go to candidates
          </Button>
        }
      />
    );
  }

  return (
    <>
      <Tiles data={data} />

      <div className="mt-6 mb-3 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[13px] text-ink-muted" role="status">
          {refreshNote(data, updatedAt)}
        </p>
        <RegradeButton testId={test.id} submitted={stats.submitted} />
        <DownloadReportButton testId={test.id} />
        {test.questionCounts.subjective > 0 && (
          <Button variant="primary" icon={PenLine} disabled={!toGrade} onClick={onGrade}>
            Grade written answers
          </Button>
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label="Search" className="min-w-56 flex-1">
          <Input
            type="search"
            placeholder="Name, email or roll number"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        <FilterSelect<StatusFilter>
          label="Status"
          value={state.status}
          onChange={(status) => update({ status })}
          options={[
            { value: 'all', label: 'All' },
            { value: 'not_started', label: 'Not started' },
            { value: 'in_progress', label: 'In progress' },
            { value: 'submitted', label: 'Submitted' },
          ]}
        />
        {test.passPercent !== null && (
          <FilterSelect<ResultFilter>
            label="Result"
            value={state.result}
            onChange={(result) => update({ result })}
            options={[
              { value: 'all', label: 'All' },
              { value: 'pass', label: 'Pass' },
              { value: 'fail', label: 'Fail' },
              { value: 'pending', label: 'Pending' },
            ]}
          />
        )}
        <FilterSelect<GradingFilter>
          label="Grading"
          value={state.grading}
          onChange={(grading) => update({ grading })}
          options={[
            { value: 'all', label: 'All' },
            { value: 'needs_review', label: 'Needs marks' },
            { value: 'pending', label: 'Code being graded' },
            { value: 'complete', label: 'Fully graded' },
          ]}
        />
        <FilterSelect<IntegrityFilter>
          label="Integrity"
          value={state.integrity}
          onChange={(integrity) => update({ integrity })}
          options={[
            { value: 'all', label: 'All' },
            { value: 'clean', label: 'Clean' },
            { value: 'review', label: 'Review' },
            { value: 'suspicious', label: 'Suspicious' },
          ]}
        />
      </div>

      {hasFilters(state) && visible.length > 0 && (
        <div className="mb-3 flex items-center gap-2 text-ink-secondary">
          <span role="status">
            {formatNumber(visible.length)} of {plural(rows.length, 'candidate')}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setText('');
              update({ ...DEFAULT_LIST, sort: state.sort, dir: state.dir });
            }}
          >
            Clear filters
          </Button>
        </div>
      )}

      {visible.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface">
          <EmptyState
            icon={ListFilter}
            title="No candidate matches"
            description="Check the spelling, or clear the filters to see everyone again."
            action={
              <Button
                onClick={() => {
                  setText('');
                  update({ ...DEFAULT_LIST, sort: state.sort, dir: state.dir });
                }}
              >
                Clear filters
              </Button>
            }
          />
        </div>
      ) : (
        <ResultsTable
          // A new page starts at its first row.
          key={page}
          rows={shown}
          state={state}
          onSort={(key) => update(nextSort(state, key))}
          types={types}
          showResult={test.passPercent !== null}
          reportBase={`/admin/tests/${test.id}/attempts`}
          search={listSearch({ ...state, page })}
          onAction={actions.open}
        />
      )}
      <Pagination
        page={page}
        pageSize={PAGE_SIZE}
        total={visible.length}
        noun="candidates"
        onPage={(next) => update({ page: next })}
      />
      {actions.dialog}
    </>
  );
}

/** The search text while it is typed; the address follows shortly after the last key. */
function useSearchText(committed: string, commit: (text: string) => void) {
  const [text, setText] = useState(committed);
  const [lastCommitted, setLastCommitted] = useState(committed);
  // Changed from outside (browser history, "Clear filters"): show that value instead.
  if (committed !== lastCommitted) {
    setLastCommitted(committed);
    if (committed !== text.trim()) setText(committed);
  }
  useEffect(() => {
    if (text.trim() === committed) return;
    const timer = setTimeout(() => commit(text.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  });
  return [text, setText] as const;
}

function FilterSelect<V extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: V;
  onChange: (value: V) => void;
  options: readonly SelectOption<V>[];
}) {
  return (
    <Field label={label} className="w-40">
      <Select value={value} onValueChange={onChange} options={options} />
    </Field>
  );
}

function Tiles({ data: { rows, stats, test } }: { data: ResultsResponse }) {
  const toReview = rows.filter(({ attempt }) => attempt?.integrity === 'review').length;
  return (
    <StatGrid>
      <StatTile
        label="Registered"
        value={formatNumber(stats.registered)}
        detail={`${formatNumber(stats.notStarted)} not started`}
      />
      <StatTile
        label="Started"
        value={formatNumber(stats.registered - stats.notStarted)}
        detail={`${formatNumber(stats.inProgress)} in progress now`}
      />
      <StatTile
        label="Submitted"
        value={formatNumber(stats.submitted)}
        detail={
          stats.passed !== null && test.passPercent !== null
            ? `${formatNumber(stats.passed)} passed (${formatPercent(test.passPercent)} needed)`
            : 'No pass mark set'
        }
      />
      <StatTile
        label="Average score"
        value={formatPercent(stats.averagePercent)}
        detail={
          stats.highestPercent === null ? 'No scores yet' : `Highest ${formatPercent(stats.highestPercent)}`
        }
      />
      <StatTile
        label="Needs marks"
        value={formatNumber(stats.needsReview)}
        detail={
          stats.gradingPending > 0
            ? `Code of ${formatNumber(stats.gradingPending)} more being graded`
            : 'Candidates to grade'
        }
      />
      <StatTile
        label="Suspicious"
        value={formatNumber(stats.flagged)}
        detail={`${formatNumber(toReview)} more to review`}
      />
    </StatGrid>
  );
}

function refreshNote(data: ResultsResponse, updatedAt: number): string {
  const at = `Updated ${formatTime(updatedAt)}.`;
  const interval = resultsRefresh(data);
  if (interval === false) return at;
  const reason = data.stats.gradingPending > 0 ? 'code is being graded' : 'candidates are taking the test';
  return `${at} Refreshes every ${interval / 1000} seconds while ${reason}.`;
}
