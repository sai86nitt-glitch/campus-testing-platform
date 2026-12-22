import { memo, useDeferredValue, useMemo, useState } from 'react';
import { Ellipsis, FileText, Pencil, Trash2 } from 'lucide-react';
import type { ResultRow } from '../../../../../../shared/types';
import {
  Badge,
  Button,
  Card,
  CopyButton,
  DropdownMenu,
  EmptyState,
  Field,
  IconButton,
  Input,
  MenuItem,
  MenuSeparator,
  Select,
  SortableTh,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  useSort,
  type Tone,
} from '../../../../components/ui';
import { formatNumber, plural } from '../../../../lib/format';
import { candidateStatus, STATUS_LABELS, STATUSES, type CandidateStatus } from './status';

const STATUS_TONES: Record<CandidateStatus, Tone> = {
  not_started: 'neutral',
  in_progress: 'accent',
  submitted: 'success',
};
const SOURCE_LABELS = { invited: 'By an admin', self: 'Share link' } as const;

const COLUMNS = {
  name: (r: ResultRow) => r.candidate.name,
  email: (r: ResultRow) => r.candidate.email,
  rollNumber: (r: ResultRow) => r.candidate.rollNumber,
  college: (r: ResultRow) => r.candidate.college,
  branch: (r: ResultRow) => r.candidate.branch,
  phone: (r: ResultRow) => r.candidate.phone,
  source: (r: ResultRow) => SOURCE_LABELS[r.candidate.source],
  status: (r: ResultRow) => STATUSES.indexOf(candidateStatus(r)),
};
const HEADINGS: [keyof typeof COLUMNS, string][] = [
  ['name', 'Name'],
  ['email', 'Email'],
  ['rollNumber', 'Roll number'],
  ['college', 'College'],
  ['branch', 'Branch'],
  ['phone', 'Phone'],
  ['source', 'Added'],
  ['status', 'Status'],
];

export function CandidateTable({
  rows,
  onEdit,
  onDelete,
}: {
  rows: readonly ResultRow[];
  /** Both must be stable, or every row renders again with each letter typed in the search. */
  onEdit: (row: ResultRow) => void;
  onDelete: (row: ResultRow) => void;
}) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<CandidateStatus | 'all'>('all');
  const query = useDeferredValue(search).trim().toLowerCase();

  const searchable = useMemo(
    () =>
      rows.map((row) => {
        const { name, email, rollNumber, college, branch, phone } = row.candidate;
        return {
          row,
          status: candidateStatus(row),
          text: [name, email, rollNumber, college, branch, phone].join('\n').toLowerCase(),
        };
      }),
    [rows],
  );
  const shown = useMemo(
    () =>
      searchable
        .filter((entry) => (status === 'all' || entry.status === status) && entry.text.includes(query))
        .map((entry) => entry.row),
    [searchable, status, query],
  );
  const { sorted, sort, toggleSort } = useSort(shown, COLUMNS, { key: 'name', direction: 'asc' });
  const countOf = (wanted: CandidateStatus) => searchable.filter((entry) => entry.status === wanted).length;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Field label="Search candidates" hideLabel className="w-88">
          <Input
            type="search"
            placeholder="Search name, email, roll number or college"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        <Field label="Status" hideLabel className="w-52">
          <Select
            value={status}
            onValueChange={setStatus}
            options={[
              { value: 'all', label: `All statuses (${formatNumber(rows.length)})` },
              ...STATUSES.map((value) => ({
                value,
                label: `${STATUS_LABELS[value]} (${formatNumber(countOf(value))})`,
              })),
            ]}
          />
        </Field>
        <p role="status" className="ml-auto text-[13px] text-ink-muted">
          {shown.length === rows.length
            ? plural(rows.length, 'candidate')
            : `${formatNumber(shown.length)} of ${plural(rows.length, 'candidate')}`}
        </p>
      </div>
      {sorted.length === 0 ? (
        <Card>
          <EmptyState
            title="No candidates match"
            description="Nobody on the list has this text and status."
            action={
              <Button
                onClick={() => {
                  setSearch('');
                  setStatus('all');
                }}
              >
                Show all candidates
              </Button>
            }
          />
        </Card>
      ) : (
        <Table label="Candidates" maxHeight="max(20rem, calc(100dvh - 23rem))">
          <TableHead>
            <TableRow>
              {HEADINGS.map(([key, heading]) => (
                <SortableTh key={key} sortKey={key} sort={sort} onSort={toggleSort}>
                  {heading}
                </SortableTh>
              ))}
              {/* Stays in view when long values make the table wider than the window. */}
              <Th tight className="right-0 z-20">
                Personal link<span className="sr-only"> and actions</span>
              </Th>
            </TableRow>
          </TableHead>
          <TableBody>
            {sorted.map((row) => (
              <CandidateRow key={row.candidate.id} row={row} onEdit={onEdit} onDelete={onDelete} />
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

const CandidateRow = memo(function CandidateRow({
  row,
  onEdit,
  onDelete,
}: {
  row: ResultRow;
  onEdit: (row: ResultRow) => void;
  onDelete: (row: ResultRow) => void;
}) {
  const { candidate, attempt } = row;
  const status = candidateStatus(row);
  return (
    <TableRow className="group">
      <Td title={candidate.name} className="max-w-44 min-w-36 truncate font-medium min-[1400px]:max-w-56">
        {candidate.name}
      </Td>
      <Td title={candidate.email} className="max-w-48 truncate text-ink-secondary min-[1400px]:max-w-72">
        {candidate.email}
      </Td>
      {[candidate.rollNumber, candidate.college, candidate.branch, candidate.phone].map((value, i) => (
        <Td key={i} title={value} className="max-w-33 truncate text-ink-secondary">
          {value || '–'}
        </Td>
      ))}
      <Td className="whitespace-nowrap text-ink-secondary">{SOURCE_LABELS[candidate.source]}</Td>
      <Td>
        <Badge tone={STATUS_TONES[status]} dot>
          {STATUS_LABELS[status]}
        </Badge>
      </Td>
      <Td tight className="sticky right-0 bg-surface whitespace-nowrap group-hover:bg-canvas">
        <CopyButton
          iconOnly
          size="sm"
          variant="ghost"
          value={candidate.inviteUrl}
          label={`Copy the personal link of ${candidate.name}`}
        />
        <DropdownMenu
          align="end"
          trigger={
            <IconButton size="sm" label={`Actions for ${candidate.name}`} tooltip="Actions" icon={Ellipsis} />
          }
        >
          {attempt && (
            <MenuItem icon={FileText} to={`/admin/tests/${candidate.testId}/attempts/${attempt.id}`}>
              Open report
            </MenuItem>
          )}
          <MenuItem icon={Pencil} onSelect={() => onEdit(row)}>
            Edit details
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={Trash2}
            tone="danger"
            hint={attempt ? 'Needs a reset of their attempt first' : undefined}
            onSelect={() => onDelete(row)}
          >
            Delete
          </MenuItem>
        </DropdownMenu>
      </Td>
    </TableRow>
  );
});
