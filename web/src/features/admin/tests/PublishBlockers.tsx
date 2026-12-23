import { CircleDashed } from 'lucide-react';
import { Link } from 'react-router';

/**
 * What the API says is missing before the test can be published. Every rule it checks (SPEC §4) is about
 * questions, so that is where each item leads.
 */
export function PublishBlockers({
  testId,
  blockers,
  onFollow,
}: {
  testId: number;
  blockers: readonly string[];
  onFollow?: () => void;
}) {
  return (
    <ul className="divide-y divide-line rounded-lg border border-line">
      {blockers.map((blocker) => (
        <li key={blocker} className="flex items-start gap-3 px-3.5 py-3">
          <CircleDashed aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-muted" />
          <span className="min-w-0 flex-1 break-words">{blocker}</span>
          <Link
            to={`/admin/tests/${testId}/questions`}
            onClick={onFollow}
            className="shrink-0 rounded-sm font-medium text-accent-strong hover:underline"
          >
            Fix in Questions
          </Link>
        </li>
      ))}
    </ul>
  );
}
