import { CircleCheck } from 'lucide-react';
import type { CandidateHome } from '../../../../shared/types';
import { Card } from '../../components/ui';
import { formatDateTimeZone } from '../../lib/format';
import { endedText } from '../exam/engine';
import { Facts } from './Facts';
import { AnotherPerson } from './PersonalLink';

export function Submitted({ home, shareToken }: { home: CandidateHome; shareToken: string | null }) {
  const { candidate, test, submittedAt, submitReason } = home;
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header>
        <CircleCheck aria-hidden className="mb-3 size-8 text-success-ink" strokeWidth={1.75} />
        <h1 className="text-2xl leading-8 font-semibold tracking-tight">Your test has been submitted</h1>
        <p className="mt-2 max-w-prose text-ink-secondary">
          {submitReason === 'candidate'
            ? `Thank you, ${candidate.name}. Your answers have arrived.`
            : endedText(submitReason, test.proctoring.maxViolations)}
        </p>
      </header>
      <Card>
        <Facts
          facts={[
            { label: 'Test', value: test.title },
            { label: 'Submitted', value: formatDateTimeZone(submittedAt) },
            { label: 'Candidate', value: candidate.name, detail: candidate.email },
          ]}
        />
      </Card>
      <Card title="What happens next">
        <p className="max-w-prose text-ink-secondary">
          The organisers review the answers and tell you about the next steps. You cannot change your answers
          any more, and scores are not shown here. There is nothing else to do.
        </p>
      </Card>
      {shareToken && (
        <AnotherPerson shareToken={shareToken} question="Is someone else taking the test on this computer?" />
      )}
    </div>
  );
}
