import { useEffect, useState } from 'react';
import { Alert, Button, Spinner } from '../../../components/ui';
import type { CodingQuestionProps } from './CodingQuestion';

type CodingModule = typeof import('./CodingQuestion');

let loaded: CodingModule | null = null;
let pending: Promise<CodingModule> | null = null;

/**
 * The editor (CodeMirror) is only downloaded for tests that have a coding question. The exam screen calls
 * this when it opens, so the chunk is already there when the candidate reaches the question, also if the
 * connection has dropped by then. A failed download can be repeated.
 */
export function loadCodingQuestion(): Promise<CodingModule> {
  pending ??= import('./CodingQuestion').then(
    (module) => (loaded = module),
    (error: unknown) => {
      pending = null;
      throw error;
    },
  );
  return pending;
}

export function CodingQuestionSlot(props: CodingQuestionProps) {
  const [module, setModule] = useState(loaded);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (module || failed) return;
    let cancelled = false;
    loadCodingQuestion().then(
      (next) => !cancelled && setModule(next),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [module, failed]);

  if (module) return <module.default {...props} />;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-8">
      {failed ? (
        <Alert
          tone="warning"
          role="alert"
          className="max-w-xl"
          title="The code editor could not be loaded"
          action={
            <Button size="sm" onClick={() => setFailed(false)}>
              Try again
            </Button>
          }
        >
          Check your internet connection and try again. Code you already wrote for this question is safe, and
          you can answer the other questions in the meantime.
        </Alert>
      ) : (
        <div role="status" className="flex items-center gap-3 text-ink-secondary">
          <Spinner className="size-5" />
          Loading the code editor…
        </div>
      )}
    </div>
  );
}
