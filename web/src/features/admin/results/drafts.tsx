/** Marks typed but not saved yet, kept above the forms so that switching a tab or an answer loses nothing. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker } from 'react-router';
import { ConfirmDialog } from '../../../components/ui';
import { plural } from '../../../lib/format';

export interface Draft {
  /** As typed, so "1." stays "1.". */
  score: string;
  comment: string;
}

export interface Drafts {
  get: (answerId: number) => Draft | null;
  set: (answerId: number, draft: Draft | null) => void;
  /** Reads the latest value, also right after set() and before the next render. */
  count: () => number;
  clear: () => void;
}

export function useDrafts(): Drafts {
  const [drafts, setDrafts] = useState<ReadonlyMap<number, Draft>>(new Map());
  const latest = useRef(drafts);

  const update = useCallback((next: ReadonlyMap<number, Draft>) => {
    latest.current = next;
    setDrafts(next);
  }, []);
  const set = useCallback(
    (answerId: number, draft: Draft | null) => {
      const next = new Map(latest.current);
      if (draft) next.set(answerId, draft);
      else next.delete(answerId);
      update(next);
    },
    [update],
  );
  const clear = useCallback(() => update(new Map()), [update]);
  const count = useCallback(() => latest.current.size, []);

  return useMemo(
    () => ({ get: (answerId: number) => drafts.get(answerId) ?? null, set, count, clear }),
    [drafts, set, count, clear],
  );
}

/** Asks before leaving the page with unsaved marks. Render the returned element. */
export function UnsavedMarksGuard({ drafts }: { drafts: Drafts }) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      drafts.count() > 0 &&
      currentLocation.pathname + currentLocation.search !== nextLocation.pathname + nextLocation.search,
  );

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (drafts.count() > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [drafts]);

  const count = drafts.count();
  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      title="Leave without saving?"
      message={`The marks or comment you typed for ${plural(count, 'answer')} ${count === 1 ? 'has' : 'have'} not been saved and will be lost.`}
      confirmLabel="Leave without saving"
      cancelLabel="Stay"
      tone="danger"
      onConfirm={() => {
        drafts.clear();
        blocker.proceed?.();
      }}
      onCancel={() => blocker.reset?.()}
    />
  );
}
