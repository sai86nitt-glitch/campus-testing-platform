import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Download } from 'lucide-react';
import type {
  CandidateImportPreview,
  CandidateInput,
  ImportIssue,
  TestDetail,
} from '../../../../../../shared/types';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  FileDropzone,
  StatGrid,
  StatTile,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Tabs,
  Td,
  Th,
} from '../../../../components/ui';
import { api, downloadUrls, uploadFile } from '../../../../lib/api';
import { formatNumber, plural } from '../../../../lib/format';
import { errorMessage } from '../../../../lib/forms';
import { queryKeys } from '../../../../lib/queryClient';
import { groupPreview } from './preview';
import { useRefreshCandidates } from './useRefreshCandidates';

/** Checking a list means reading its start and its problems; thousands of table rows would only be slow. */
const MAX_ROWS_SHOWN = 300;

interface Outcome {
  created: number;
  skippedExisting: number;
  rowsLeftOut: number;
}

/** Choose a file → check what will happen → add. Nothing is saved before the last step. */
export function BulkUploadDialog({
  test,
  registeredEmails,
  onClose,
}: {
  test: TestDetail;
  /** Lower-case emails of the candidates the test has. */
  registeredEmails: ReadonlySet<string>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const refresh = useRefreshCandidates(test.id);
  const [preview, setPreview] = useState<CandidateImportPreview | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const groups = useMemo(
    () => preview && groupPreview(preview, registeredEmails),
    [preview, registeredEmails],
  );

  const read = useMutation({
    mutationFn: async (file: File) => {
      const [result] = await Promise.all([
        uploadFile('POST /api/admin/tests/:id/candidates/import/preview', { id: test.id }, file),
        // "Already registered" below compares with this list, and students may be registering meanwhile.
        queryClient.invalidateQueries({ queryKey: queryKeys.tests.results(test.id) }),
      ]);
      return result;
    },
    onSuccess: setPreview,
  });

  const add = useMutation({
    // The registered ones are sent too: the API skips them and counts them, so the numbers are its own.
    mutationFn: (candidates: CandidateInput[]) =>
      api('POST /api/admin/tests/:id/candidates/bulk', { params: { id: test.id }, body: { candidates } }),
    onSuccess: (result) => {
      // Before the refresh: with the new candidates known, the preview would call them already registered.
      setOutcome({ ...result, rowsLeftOut: groups?.rowsLeftOut ?? 0 });
      void refresh();
    },
  });

  const startOver = () => {
    setPreview(null);
    setOutcome(null);
    read.reset();
    add.reset();
  };

  if (outcome) return <Done test={test} outcome={outcome} onStartOver={startOver} onClose={onClose} />;

  if (!preview || !groups) {
    return (
      <Dialog
        key="choose"
        open
        onClose={onClose}
        title="Bulk upload"
        description="Add many candidates from an Excel or CSV file. You see what will be added before anything is saved."
        footer={<Button onClick={onClose}>Cancel</Button>}
      >
        <div className="space-y-5">
          <div className="flex items-start justify-between gap-6">
            <p className="text-ink-secondary">
              The file needs the columns <strong>Name</strong> and <strong>Email</strong>. Roll Number,
              College, Branch and Phone are optional. Start from the template, or use your own list with these
              column names.
            </p>
            <Button href={downloadUrls.candidateTemplate()} download icon={Download}>
              Download template
            </Button>
          </div>
          <FileDropzone
            label="Choose a file or drop it here"
            accept={['.xlsx', '.csv']}
            onFile={(file) => read.mutate(file)}
            busy={read.isPending}
            error={read.isError ? errorMessage(read.error) : null}
          />
        </div>
      </Dialog>
    );
  }

  const { toAdd, alreadyRegistered, rowsLeftOut, issues } = groups;
  const nothing = preview.candidates.length === 0;
  const tabs = [
    toAdd.length > 0 && {
      value: 'add',
      label: 'Will be added',
      count: formatNumber(toAdd.length),
      panel: <CandidateRows label="Candidates that will be added" candidates={toAdd} />,
    },
    issues.length > 0 && {
      value: 'issues',
      label: 'Errors and warnings',
      count: formatNumber(issues.length),
      panel: <IssueRows issues={issues} />,
    },
    alreadyRegistered.length > 0 && {
      value: 'registered',
      label: 'Already registered',
      count: formatNumber(alreadyRegistered.length),
      panel: <CandidateRows label="Already registered candidates" candidates={alreadyRegistered} />,
    },
  ].filter((tab) => tab !== false);

  return (
    <Dialog
      key="check"
      open
      onClose={onClose}
      size="xl"
      title="Check the list"
      description={<span className="break-all">{preview.fileName}. Nothing has been saved yet.</span>}
      footer={
        <>
          <Button onClick={startOver} disabled={add.isPending} className="mr-auto">
            Choose another file
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          {toAdd.length > 0 && (
            <Button
              variant="primary"
              loading={add.isPending}
              data-autofocus
              onClick={() => add.mutate(preview.candidates.map((entry) => entry.candidate))}
            >
              Add {plural(toAdd.length, 'candidate')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-5">
        {add.isError && (
          <Alert tone="danger" title="The list was not added">
            {errorMessage(add.error)} It is safe to try again: candidates who are already registered are
            skipped.
          </Alert>
        )}
        {nothing ? (
          <Alert tone="danger" title="No candidate can be added from this file">
            Fix the problems below in the file, save it and choose it again.
          </Alert>
        ) : (
          <StatGrid>
            <StatTile
              label="Will be added"
              value={formatNumber(toAdd.length)}
              detail="with a personal link each"
            />
            <StatTile
              label="Already registered"
              value={formatNumber(alreadyRegistered.length)}
              detail="skipped, not changed"
            />
            <StatTile
              label="Rows with errors"
              value={formatNumber(rowsLeftOut)}
              detail={rowsLeftOut > 0 ? 'left out, see below' : 'none left out'}
            />
          </StatGrid>
        )}
        {!nothing && toAdd.length === 0 && (
          <Alert tone="info">
            {rowsLeftOut > 0
              ? 'There is nobody new to add: every row without errors is already registered for this test.'
              : 'There is nobody new to add: everyone in this file is already registered for this test.'}
          </Alert>
        )}
        {tabs.length > 0 && <Tabs label="Rows of the file" tabs={tabs} />}
      </div>
    </Dialog>
  );
}

function Done({
  test,
  outcome,
  onStartOver,
  onClose,
}: {
  test: TestDetail;
  outcome: Outcome;
  onStartOver: () => void;
  onClose: () => void;
}) {
  const { created, skippedExisting, rowsLeftOut } = outcome;
  return (
    <Dialog
      key="done"
      open
      onClose={onClose}
      title={created === 0 ? 'No candidates were added' : `${plural(created, 'candidate')} added`}
      footer={
        <>
          <Button onClick={onStartOver}>Upload another file</Button>
          <Button variant="primary" onClick={onClose} data-autofocus>
            Done
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ul className="space-y-2">
          {created > 0 && (
            <OutcomeItem done>{plural(created, 'candidate')} added, each with a personal link</OutcomeItem>
          )}
          {skippedExisting > 0 && (
            <OutcomeItem>
              {plural(skippedExisting, 'candidate')} skipped: already registered, details not changed
            </OutcomeItem>
          )}
          {rowsLeftOut > 0 && (
            <OutcomeItem>
              {plural(rowsLeftOut, 'row')} left out because of errors. Correct them in the file and upload it
              again; everyone who was added now is skipped then.
            </OutcomeItem>
          )}
        </ul>
        {created > 0 && (
          <Alert
            tone="info"
            title="Next: send the links"
            action={
              <Button size="sm" href={downloadUrls.candidateLinksExport(test.id)} download icon={Download}>
                Export links
              </Button>
            }
          >
            The Excel file has every candidate with their personal link, ready for a mail merge.
            {test.status === 'draft' && ' Candidates cannot start until you publish the test.'}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}

function OutcomeItem({ done, children }: { done?: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5">
      {done ? (
        <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success-ink" />
      ) : (
        <span aria-hidden className="mx-1.25 mt-2 size-1.5 shrink-0 rounded-full bg-line-control" />
      )}
      <span className="min-w-0">{children}</span>
    </li>
  );
}

const TABLE_HEIGHT = 'max(12rem, calc(100dvh - 29rem))';

function CandidateRows({ label, candidates }: { label: string; candidates: CandidateInput[] }) {
  return (
    <Capped total={candidates.length} noun="candidate">
      <Table label={label} maxHeight={TABLE_HEIGHT}>
        <TableHead>
          <TableRow>
            <Th>Name</Th>
            <Th>Email</Th>
            <Th>Roll number</Th>
            <Th>College</Th>
            <Th>Branch</Th>
            <Th>Phone</Th>
          </TableRow>
        </TableHead>
        <TableBody>
          {candidates.slice(0, MAX_ROWS_SHOWN).map((c) => (
            <TableRow key={c.email}>
              {[c.name, c.email, c.rollNumber, c.college, c.branch, c.phone].map((value, i) => (
                <Td
                  key={i}
                  title={value}
                  className={`max-w-56 truncate ${i > 0 ? 'text-ink-secondary' : ''}`}
                >
                  {value || '–'}
                </Td>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Capped>
  );
}

function IssueRows({ issues }: { issues: ImportIssue[] }) {
  const severalSheets = new Set(issues.map((issue) => issue.sheet).filter(Boolean)).size > 1;
  return (
    <Capped total={issues.length} noun="message">
      <Table label="Errors and warnings" maxHeight={TABLE_HEIGHT}>
        <TableHead>
          <TableRow>
            {severalSheets && <Th>Sheet</Th>}
            <Th>Row</Th>
            <Th>Column</Th>
            <Th>Kind</Th>
            <Th className="w-full">Problem</Th>
          </TableRow>
        </TableHead>
        <TableBody>
          {issues.slice(0, MAX_ROWS_SHOWN).map((issue, i) => (
            <TableRow key={i}>
              {severalSheets && <Td className="max-w-40 truncate">{issue.sheet || '–'}</Td>}
              <Td className="whitespace-nowrap tabular-nums">{issue.row ?? 'Whole file'}</Td>
              <Td className="whitespace-nowrap">{issue.column ?? '–'}</Td>
              <Td>
                <Badge tone={issue.level === 'error' ? 'danger' : 'warning'}>
                  {issue.level === 'error' ? 'Error' : 'Warning'}
                </Badge>
              </Td>
              <Td className="break-words">{issue.message}</Td>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Capped>
  );
}

function Capped({ total, noun, children }: { total: number; noun: string; children: ReactNode }) {
  return (
    <>
      {children}
      {total > MAX_ROWS_SHOWN && (
        <p className="mt-2 text-[13px] text-ink-muted">
          The first {MAX_ROWS_SHOWN} of {plural(total, noun)} are shown.
        </p>
      )}
    </>
  );
}
