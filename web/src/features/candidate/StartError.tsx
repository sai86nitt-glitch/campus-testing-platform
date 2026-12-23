import type { RequirementFailure } from '../../../../shared/device';
import { Alert } from '../../components/ui';
import { isApiError } from '../../lib/api';
import { errorMessage } from '../../lib/forms';
import { waitText } from './wording';

/** Why the server did not start the test, next to the button that was pressed. */
export function StartError({ error }: { error: unknown }) {
  if (!error) return null;
  const failures = requirementFailures(error);
  return (
    <Alert tone="danger" title={'The test could not be opened'}>
      {failures.length > 1 ? (
        <ul className="list-disc space-y-1 pl-5">
          {failures.map((failure) => (
            <li key={failure.id}>{failure.message}</li>
          ))}
        </ul>
      ) : isApiError(error, 'rate_limited') && error.retryAfterMs ? (
        `Too many people are starting from your network right now. Try again ${waitText(error.retryAfterMs)}.`
      ) : (
        errorMessage(error)
      )}
    </Alert>
  );
}

function requirementFailures(error: unknown): RequirementFailure[] {
  if (!isApiError(error, 'requirements_not_met')) return [];
  const failures = (error.details as { failures?: unknown } | undefined)?.failures;
  if (!Array.isArray(failures)) return [];
  return failures.filter(
    (f): f is RequirementFailure => typeof f?.id === 'string' && typeof f?.message === 'string',
  );
}
