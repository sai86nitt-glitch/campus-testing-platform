import { Outlet, useParams } from 'react-router';
import { PageHeader, TabLinks } from '../../../components/ui';

/** Placeholder layout: the tabs and the outlet are final, the header is not. */
export default function TestWorkspace() {
  const { testId } = useParams();
  const base = `/admin/tests/${testId}`;
  return (
    <>
      <PageHeader title={`Test ${testId}`} back={{ to: '/admin', label: 'Tests' }} className="mb-4" />
      <TabLinks
        label="Test sections"
        className="mb-6"
        links={[
          { to: base, label: 'Overview', end: true },
          { to: `${base}/questions`, label: 'Questions' },
          { to: `${base}/candidates`, label: 'Candidates' },
          { to: `${base}/results`, label: 'Results' },
          { to: `${base}/settings`, label: 'Settings' },
        ]}
      />
      <Outlet />
    </>
  );
}
