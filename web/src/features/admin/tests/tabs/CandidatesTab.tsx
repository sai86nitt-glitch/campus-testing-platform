import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Plus, Upload, Users } from 'lucide-react';
import type { ResultRow, TestDetail } from '../../../../../../shared/types';
import { Button, Card, EmptyState, ErrorState, LoadingArea } from '../../../../components/ui';
import { api, downloadUrls } from '../../../../lib/api';
import { queryKeys } from '../../../../lib/queryClient';
import { BulkUploadDialog } from '../candidates/BulkUploadDialog';
import { CandidateDialog } from '../candidates/CandidateDialog';
import { CandidateTable } from '../candidates/CandidateTable';
import { DeleteCandidateDialog } from '../candidates/DeleteCandidateDialog';
import { LIVE_REFRESH_MS, TestGate } from '../useTest';

export default function CandidatesTab() {
  return <TestGate>{(test) => <Candidates test={test} />}</TestGate>;
}

type Open = { dialog: 'add' | 'upload' } | { dialog: 'edit' | 'delete'; row: ResultRow } | null;

function Candidates({ test }: { test: TestDetail }) {
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  // The API lists candidates together with their attempts; the Results tab shares this cache entry.
  const results = useQuery({
    queryKey: queryKeys.tests.results(test.id),
    queryFn: ({ signal }) => api('GET /api/admin/tests/:id/results', { params: { id: test.id }, signal }),
    refetchInterval: test.status === 'published' || test.inProgressCount > 0 ? LIVE_REFRESH_MS : false,
  });
  const rows = results.data?.rows;
  const emails = useMemo(() => new Set(rows?.map((row) => row.candidate.email.toLowerCase())), [rows]);
  const actions = useMemo(
    () => ({
      edit: (row: ResultRow) => setOpen({ dialog: 'edit', row }),
      delete: (row: ResultRow) => setOpen({ dialog: 'delete', row }),
    }),
    [],
  );

  if (!rows) {
    return results.isError ? (
      <ErrorState
        title="Could not load the candidates"
        error={results.error}
        onRetry={() => results.refetch()}
      />
    ) : (
      <LoadingArea label="Loading the candidates" />
    );
  }

  const add = (variant?: 'primary') => (
    <Button variant={variant} icon={Plus} onClick={() => setOpen({ dialog: 'add' })}>
      Add candidate
    </Button>
  );
  const upload = (variant?: 'primary') => (
    <Button variant={variant} icon={Upload} onClick={() => setOpen({ dialog: 'upload' })}>
      Bulk upload
    </Button>
  );

  return (
    <>
      {rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={Users}
            title={test.accessMode === 'open' ? 'Nobody has registered yet' : 'No candidates yet'}
            description={
              test.accessMode === 'open'
                ? 'Candidates appear here when they register with the share link on the Overview tab. You can also add them yourself: each one gets a personal link.'
                : 'This test is invite-only. Upload your list of candidates or add them one by one. Each one gets a personal link to send to them.'
            }
            action={
              <>
                {add()}
                {upload('primary')}
              </>
            }
          />
        </Card>
      ) : (
        <>
          <div className="mb-4 flex items-start justify-between gap-6">
            <p className="max-w-2xl text-ink-secondary">
              A personal link opens the test for its candidate without a password, so send each link only to
              its owner. Export links gives you an Excel file with all of them for a mail merge.
            </p>
            <div className="flex shrink-0 gap-2">
              <Button href={downloadUrls.candidateLinksExport(test.id)} download icon={Download}>
                Export links
              </Button>
              {upload()}
              {add('primary')}
            </div>
          </div>
          <CandidateTable rows={rows} onEdit={actions.edit} onDelete={actions.delete} />
        </>
      )}
      {open?.dialog === 'add' && <CandidateDialog test={test} onClose={close} />}
      {open?.dialog === 'edit' && (
        <CandidateDialog test={test} candidate={open.row.candidate} onClose={close} />
      )}
      {open?.dialog === 'delete' && <DeleteCandidateDialog row={open.row} onClose={close} />}
      {open?.dialog === 'upload' && (
        <BulkUploadDialog test={test} registeredEmails={emails} onClose={close} />
      )}
    </>
  );
}
