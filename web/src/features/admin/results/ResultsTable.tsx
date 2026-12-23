import { memo } from 'react';
import { Ellipsis } from 'lucide-react';
import { Link } from 'react-router';
import type { QuestionType } from '../../../../../shared/constants';
import type { AttemptSummary, ResultRow } from '../../../../../shared/types';
import { IntegrityBadge } from '../../../components/StatusBadges';
import {
  Badge,
  DropdownMenu,
  IconButton,
  SortableTh,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '../../../components/ui';
import { formatDuration, formatPercent, formatScore } from '../../../lib/format';
import { AttemptMenuItems, type ActionTarget, type AttemptAction } from './AttemptActions';
import { Connection, TimeLeft } from './clock';
import type { ListState, SortKey } from './listState';
import { attemptResult, END_REASON, GRADING_LABELS, RESULT_LOOK, TYPE_LABELS } from './wording';

export function ResultBadge({ attempt }: { attempt: AttemptSummary }) {
  const result = attemptResult(attempt);
  if (!result) return <span className="text-ink-muted">–</span>;
  return <Badge tone={RESULT_LOOK[result].tone}>{RESULT_LOOK[result].label}</Badge>;
}

export function AttemptStatusBadge({ attempt }: { attempt: AttemptSummary }) {
  return attempt.status === 'in_progress' ? (
    <Badge tone="success" dot>
      In progress
    </Badge>
  ) : (
    <Badge>Submitted</Badge>
  );
}

export interface ResultsTableProps {
  /** One page of the filtered and sorted list. */
  rows: ResultRow[];
  state: ListState;
  onSort: (key: SortKey) => void;
  /** Question types the test has; the others get no column. */
  types: QuestionType[];
  showResult: boolean;
  /** Address of the reports without the attempt id, and the query that carries the list state. */
  reportBase: string;
  search: string;
  onAction: (action: AttemptAction, target: ActionTarget) => void;
}

export function ResultsTable({
  rows,
  state,
  onSort,
  types,
  showResult,
  reportBase,
  search,
  onAction,
}: ResultsTableProps) {
  const sort = { key: state.sort, direction: state.dir };
  const header = { sort, onSort };
  // Eleven columns have to fit into 1232 px. The kit's SortableTh has no `tight`; this matches <Td tight>.
  const slim = { ...header, className: 'px-0!' };
  return (
    <Table label="Results" maxHeight="max(26rem, calc(100dvh - 15rem))">
      <TableHead>
        <TableRow>
          <SortableTh sortKey="name" {...header}>
            Candidate
          </SortableTh>
          <SortableTh sortKey="status" {...header}>
            Status
          </SortableTh>
          <SortableTh sortKey="score" {...slim} numeric>
            Score
          </SortableTh>
          {showResult && (
            <SortableTh sortKey="result" {...slim}>
              Result
            </SortableTh>
          )}
          {types.map((type) => (
            <SortableTh key={type} sortKey={type} {...slim} numeric>
              {TYPE_LABELS[type]}
            </SortableTh>
          ))}
          <SortableTh sortKey="time" {...slim} numeric>
            Time
          </SortableTh>
          <SortableTh sortKey="violations" {...slim} numeric>
            Violations
          </SortableTh>
          <SortableTh sortKey="away" {...slim} numeric>
            Away
          </SortableTh>
          <SortableTh sortKey="integrity" {...slim}>
            Integrity
          </SortableTh>
          <Th tight>
            <span className="sr-only">Actions</span>
          </Th>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row) => (
          <Row
            key={row.candidate.id}
            row={row}
            types={types}
            showResult={showResult}
            reportLink={row.attempt ? `${reportBase}/${row.attempt.id}${search}` : null}
            onAction={onAction}
          />
        ))}
      </TableBody>
    </Table>
  );
}

interface RowProps {
  row: ResultRow;
  types: QuestionType[];
  showResult: boolean;
  reportLink: string | null;
  onAction: (action: AttemptAction, target: ActionTarget) => void;
}

const empty = <span className="text-ink-muted">–</span>;

const Row = memo(function Row({
  row: { candidate, attempt },
  types,
  showResult,
  reportLink,
  onAction,
}: RowProps) {
  const submitted = attempt?.status === 'submitted' ? attempt : null;
  const identity = [candidate.rollNumber, candidate.email].filter(Boolean).join(' · ');
  return (
    <TableRow>
      <Td>
        <div className="w-44 min-[90rem]:w-64">
          {reportLink ? (
            <Link
              to={reportLink}
              title={candidate.name}
              className="block truncate rounded-sm font-medium text-ink hover:text-accent-strong hover:underline"
            >
              {candidate.name}
            </Link>
          ) : (
            <span title={candidate.name} className="block truncate font-medium">
              {candidate.name}
            </span>
          )}
          <span title={identity} className="block truncate text-[13px] text-ink-muted">
            {identity}
          </span>
        </div>
      </Td>
      <Td>
        {!attempt ? (
          <span className="whitespace-nowrap text-ink-muted">Not started</span>
        ) : (
          <>
            <span className="flex items-center gap-2 text-[13px] whitespace-nowrap text-ink-secondary">
              <AttemptStatusBadge attempt={attempt} />
              {!submitted && <TimeLeft attempt={attempt} />}
            </span>
            <span className="mt-0.5 block text-[13px] whitespace-nowrap text-ink-secondary">
              {submitted ? (
                submitted.submitReason && END_REASON[submitted.submitReason]
              ) : (
                <Connection attempt={attempt} />
              )}
            </span>
          </>
        )}
      </Td>
      <Td tight numeric className="whitespace-nowrap">
        {submitted ? (
          <>
            <span className="font-medium">{formatScore(submitted.score)}</span>
            <span className="text-ink-muted"> / {formatScore(submitted.maxScore)}</span>
            <span className="block text-[13px] text-ink-secondary">{formatPercent(submitted.percent)}</span>
          </>
        ) : attempt ? (
          <span className="text-[13px] text-ink-muted">
            {attempt.answeredCount} of {attempt.questionCount}
            <span className="block">answered</span>
          </span>
        ) : (
          empty
        )}
      </Td>
      {showResult && (
        <Td tight>
          {attempt ? <ResultBadge attempt={attempt} /> : empty}
          {submitted && submitted.gradingStatus !== 'complete' && (
            <span className="mt-0.5 block text-[13px] whitespace-nowrap text-ink-secondary">
              {GRADING_LABELS[submitted.gradingStatus]}
            </span>
          )}
        </Td>
      )}
      {types.map((type) => (
        <Td key={type} tight numeric className="whitespace-nowrap">
          {submitted ? (
            <>
              {formatScore(submitted.scoreByType[type].score)}
              <span className="text-ink-muted"> / {formatScore(submitted.scoreByType[type].max)}</span>
            </>
          ) : (
            empty
          )}
        </Td>
      ))}
      <Td tight numeric className="whitespace-nowrap">
        {attempt ? formatDuration(attempt.timeTakenMs) : empty}
      </Td>
      <Td tight numeric>
        {attempt ? attempt.violationCount : empty}
      </Td>
      <Td tight numeric className="whitespace-nowrap">
        {attempt ? formatDuration(attempt.awayMs) : empty}
      </Td>
      <Td tight>{attempt ? <IntegrityBadge rating={attempt.integrity} /> : empty}</Td>
      <Td tight>
        <DropdownMenu
          align="end"
          trigger={<IconButton label={`Actions for ${candidate.name}`} tooltip="Actions" icon={Ellipsis} />}
        >
          <AttemptMenuItems
            candidate={candidate}
            attempt={attempt}
            reportLink={reportLink ?? undefined}
            onAction={onAction}
          />
        </DropdownMenu>
      </Td>
    </TableRow>
  );
});
