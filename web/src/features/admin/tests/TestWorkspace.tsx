import { useState } from 'react';
import { Outlet } from 'react-router';
import type { TestStatus } from '../../../../../shared/constants';
import type { TestDetail } from '../../../../../shared/types';
import { TestStatusBadge } from '../../../components/StatusBadges';
import { Button, PageHeader, TabLinks } from '../../../components/ui';
import { formatDateTime, formatNumber } from '../../../lib/format';
import { StatusDialog } from './StatusDialog';
import { TestGate } from './useTest';
import { testPhase } from './wording';

/** Title, status, the one status action that makes sense now, and the tabs. */
export default function TestWorkspace() {
  // The key gives every tab a fresh start when the address moves on to another test (after "Duplicate").
  return <TestGate>{(test) => <Workspace key={test.id} test={test} />}</TestGate>;
}

function Workspace({ test }: { test: TestDetail }) {
  const [changingTo, setChangingTo] = useState<TestStatus | null>(null);
  const base = `/admin/tests/${test.id}`;

  return (
    <>
      <PageHeader
        // Narrow enough to leave the button beside a long title instead of below it.
        title={<span className="block max-w-3xl">{test.title}</span>}
        documentTitle={test.title}
        back={{ to: '/admin', label: 'Tests' }}
        className="mb-4"
        meta={
          <>
            <TestStatusBadge status={test.status} />
            <WindowNote test={test} />
          </>
        }
        actions={
          test.status === 'published' ? (
            <Button onClick={() => setChangingTo('closed')}>Close test</Button>
          ) : (
            <Button variant="primary" onClick={() => setChangingTo('published')}>
              {test.status === 'draft' ? 'Publish test' : 'Re-open test'}
            </Button>
          )
        }
      />
      <TabLinks
        label="Test sections"
        className="mb-6"
        links={[
          { to: base, label: 'Overview', end: true },
          { to: `${base}/questions`, label: 'Questions', count: formatNumber(test.questionCounts.total) },
          { to: `${base}/candidates`, label: 'Candidates', count: formatNumber(test.candidateCount) },
          { to: `${base}/results`, label: 'Results' },
          { to: `${base}/settings`, label: 'Settings' },
        ]}
      />
      <Outlet />
      {changingTo && <StatusDialog test={test} next={changingTo} onClose={() => setChangingTo(null)} />}
    </>
  );
}

/** "Published" alone would be misleading while the start window keeps everyone out. */
function WindowNote({ test }: { test: TestDetail }) {
  const phase = testPhase(test);
  if (phase !== 'scheduled' && phase !== 'ended') return null;
  return (
    <span className="text-[13px] text-ink-secondary">
      {phase === 'scheduled'
        ? `Opens ${formatDateTime(test.startsAt)}`
        : `Start window ended ${formatDateTime(test.endsAt)}`}
    </span>
  );
}
