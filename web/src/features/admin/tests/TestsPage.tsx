import { useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ClipboardCheck,
  Copy,
  Ellipsis,
  FileSpreadsheet,
  FolderOpen,
  Link2,
  Plus,
  Trash2,
} from 'lucide-react';
import { Link } from 'react-router';
import { TEST_STATUSES, type TestStatus } from '../../../../../shared/constants';
import type { TestSummary } from '../../../../../shared/types';
import { TestStatusBadge } from '../../../components/StatusBadges';
import {
  Button,
  Card,
  DropdownMenu,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  LoadingArea,
  MenuItem,
  MenuSeparator,
  PageHeader,
  Select,
  SortableTh,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  useSort,
} from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate, formatDateTime, formatMinutes, formatNumber, plural } from '../../../lib/format';
import { queryKeys } from '../../../lib/queryClient';
import { NewTestDialog } from './NewTestDialog';
import { DeleteTestDialog, useDuplicateTest } from './testActions';
import { LIVE_REFRESH_MS } from './useTest';
import { marksText, testPhase } from './wording';

const STATUS_NAMES: Record<TestStatus, string> = { draft: 'Draft', published: 'Published', closed: 'Closed' };

export default function TestsPage() {
  const [creating, setCreating] = useState(false);
  const tests = useQuery({
    queryKey: queryKeys.tests.list,
    queryFn: ({ signal }) => api('GET /api/admin/tests', { signal }),
    select: (data) => data.tests,
    refetchInterval: (query) =>
      query.state.data?.tests.some((test) => test.inProgressCount > 0) ? LIVE_REFRESH_MS : false,
  });

  const newTest = (
    <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
      New test
    </Button>
  );

  return (
    <>
      <PageHeader title="Tests" actions={tests.data?.length ? newTest : undefined} />
      {tests.data ? (
        tests.data.length === 0 ? (
          <FirstRun action={newTest} />
        ) : (
          <TestList tests={tests.data} />
        )
      ) : tests.isError ? (
        <ErrorState title="Could not load the tests" error={tests.error} onRetry={() => tests.refetch()} />
      ) : (
        <LoadingArea label="Loading the tests" />
      )}
      {creating && <NewTestDialog onClose={() => setCreating(false)} />}
    </>
  );
}

const STEPS = [
  {
    icon: FileSpreadsheet,
    title: '1. Add questions',
    text: 'Create a test and import questions from an Excel file, or type them in. Multiple choice, written answers and Python coding are supported.',
  },
  {
    icon: Link2,
    title: '2. Bring in candidates',
    text: 'Share one link with everyone, or upload a list of candidates and send each of them a personal link.',
  },
  {
    icon: ClipboardCheck,
    title: '3. Read the results',
    text: 'Scores, answers and proctoring records appear as candidates submit. Download them as an Excel report.',
  },
];

function FirstRun({ action }: { action: ReactNode }) {
  return (
    <Card>
      <div className="px-3 py-6">
        <h2 className="text-base font-semibold">Set up your first test</h2>
        <p className="mt-1 text-ink-secondary">A campus test takes three steps.</p>
        <ol className="my-8 grid gap-8 md:grid-cols-3">
          {STEPS.map(({ icon: Icon, title, text }) => (
            <li key={title}>
              <Icon aria-hidden className="mb-3 size-5 text-ink-muted" strokeWidth={1.75} />
              <h3 className="font-semibold">{title}</h3>
              <p className="mt-1 max-w-sm text-ink-secondary">{text}</p>
            </li>
          ))}
        </ol>
        {action}
      </div>
    </Card>
  );
}

const COLUMNS = {
  title: (t: TestSummary) => t.title,
  status: (t: TestSummary) => TEST_STATUSES.indexOf(t.status),
  duration: (t: TestSummary) => t.durationMinutes,
  questions: (t: TestSummary) => t.questionCounts.total,
  registered: (t: TestSummary) => t.candidateCount,
  started: (t: TestSummary) => t.startedCount,
  submitted: (t: TestSummary) => t.submittedCount,
  window: (t: TestSummary) => t.startsAt ?? t.endsAt,
  updated: (t: TestSummary) => t.updatedAt,
};

function TestList({ tests }: { tests: TestSummary[] }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<TestStatus | 'all'>('all');
  const [deleting, setDeleting] = useState<TestSummary | null>(null);
  const duplicate = useDuplicateTest();

  const query = useDeferredValue(search).trim().toLowerCase();
  const shown = useMemo(
    () =>
      tests.filter(
        (test) => (status === 'all' || test.status === status) && test.title.toLowerCase().includes(query),
      ),
    [tests, status, query],
  );
  const { sorted, sort, toggleSort } = useSort(shown, COLUMNS, { key: 'updated', direction: 'desc' });
  const countOf = (wanted: TestStatus) => tests.filter((test) => test.status === wanted).length;
  const sortable = { sort, onSort: toggleSort };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Field label="Search tests" hideLabel className="w-72">
          <Input
            type="search"
            placeholder="Search by title"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        <Field label="Status" hideLabel className="w-48">
          <Select
            value={status}
            onValueChange={setStatus}
            options={[
              { value: 'all', label: `All statuses (${formatNumber(tests.length)})` },
              ...TEST_STATUSES.map((value) => ({
                value,
                label: `${STATUS_NAMES[value]} (${formatNumber(countOf(value))})`,
              })),
            ]}
          />
        </Field>
        <p role="status" className="ml-auto text-[13px] text-ink-muted">
          {sorted.length === tests.length
            ? plural(tests.length, 'test')
            : `${formatNumber(sorted.length)} of ${plural(tests.length, 'test')}`}
        </p>
      </div>
      {sorted.length === 0 ? (
        <Card>
          <EmptyState
            title="No tests match"
            description="No test has this title and status."
            action={
              <Button
                onClick={() => {
                  setSearch('');
                  setStatus('all');
                }}
              >
                Show all tests
              </Button>
            }
          />
        </Card>
      ) : (
        <Table label="Tests">
          <TableHead>
            <TableRow>
              <SortableTh sortKey="title" {...sortable} className="w-full">
                Test
              </SortableTh>
              <SortableTh sortKey="status" {...sortable}>
                Status
              </SortableTh>
              <SortableTh sortKey="duration" {...sortable} numeric>
                Duration
              </SortableTh>
              <SortableTh sortKey="questions" {...sortable} numeric>
                Questions
              </SortableTh>
              <SortableTh sortKey="registered" {...sortable} numeric>
                Registered
              </SortableTh>
              <SortableTh sortKey="started" {...sortable} numeric>
                Started
              </SortableTh>
              <SortableTh sortKey="submitted" {...sortable} numeric>
                Submitted
              </SortableTh>
              <SortableTh sortKey="window" {...sortable}>
                Start window
              </SortableTh>
              <SortableTh sortKey="updated" {...sortable}>
                Last changed
              </SortableTh>
              <Th tight>
                <span className="sr-only">Actions</span>
              </Th>
            </TableRow>
          </TableHead>
          <TableBody>
            {sorted.map((test) => (
              <TestRow
                key={test.id}
                test={test}
                duplicating={duplicate.isPending && duplicate.variables.id === test.id}
                onDuplicate={() => !duplicate.isPending && duplicate.mutate(test)}
                onDelete={() => setDeleting(test)}
              />
            ))}
          </TableBody>
        </Table>
      )}
      {deleting && <DeleteTestDialog test={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

function TestRow({
  test,
  duplicating,
  onDuplicate,
  onDelete,
}: {
  test: TestSummary;
  duplicating: boolean;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  return (
    <TableRow>
      <Td className="min-w-48">
        <Link
          to={`/admin/tests/${test.id}`}
          title={test.title}
          className="line-clamp-2 rounded-sm font-medium break-words hover:text-accent-strong hover:underline"
        >
          {test.title}
        </Link>
        <span className="block text-[13px] text-ink-muted">
          {test.accessMode === 'open' ? 'Open link' : 'Invite-only'}
        </span>
      </Td>
      <Td>
        <TestStatusBadge status={test.status} />
      </Td>
      <Td numeric className="whitespace-nowrap">
        {formatMinutes(test.durationMinutes)}
      </Td>
      <Td numeric className="whitespace-nowrap">
        {formatNumber(test.questionCounts.total)}
        <span className="block text-[13px] text-ink-muted">{marksText(test.totalMarks)}</span>
      </Td>
      <Td numeric>{formatNumber(test.candidateCount)}</Td>
      <Td numeric className="whitespace-nowrap">
        {formatNumber(test.startedCount)}
        {test.inProgressCount > 0 && (
          <span className="block text-[13px] text-ink-muted">{formatNumber(test.inProgressCount)} now</span>
        )}
      </Td>
      <Td numeric>{formatNumber(test.submittedCount)}</Td>
      <Td className="text-[13px] whitespace-nowrap text-ink-secondary">
        <WindowCell test={test} />
      </Td>
      <Td title={formatDateTime(test.updatedAt)} className="text-[13px] whitespace-nowrap text-ink-secondary">
        {formatDate(test.updatedAt)}
      </Td>
      <Td tight>
        <DropdownMenu
          align="end"
          trigger={
            <IconButton
              label={`Actions for ${test.title}`}
              tooltip="Actions"
              icon={Ellipsis}
              loading={duplicating}
            />
          }
        >
          <MenuItem icon={FolderOpen} to={`/admin/tests/${test.id}`}>
            Open
          </MenuItem>
          <MenuItem icon={Copy} onSelect={onDuplicate}>
            Duplicate
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={Trash2} tone="danger" onSelect={onDelete}>
            Delete
          </MenuItem>
        </DropdownMenu>
      </Td>
    </TableRow>
  );
}

function WindowCell({ test }: { test: TestSummary }) {
  if (test.startsAt === null && test.endsAt === null) return 'Any time';
  const phase = testPhase(test);
  return (
    <>
      {test.startsAt !== null && <span className="block">From {formatDateTime(test.startsAt)}</span>}
      {test.endsAt !== null && <span className="block">Until {formatDateTime(test.endsAt)}</span>}
      {phase === 'ended' && <span className="block font-medium text-warning-ink">Window ended</span>}
    </>
  );
}
