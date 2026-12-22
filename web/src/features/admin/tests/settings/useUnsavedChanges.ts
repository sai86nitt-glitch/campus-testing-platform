import { useCallback, useEffect, useRef } from 'react';
import { useBlocker } from 'react-router';
import { useConfirm } from '../../../../components/ui';

/**
 * Asks before leaving the page while `dirty`: inside the app with a dialog, and with the browser's own
 * question when the tab is closed or reloaded. Returns a function that allows the next navigation without
 * asking (after deleting the test there is nothing left to save).
 */
export function useUnsavedChanges(dirty: boolean): () => void {
  const confirm = useConfirm();
  const leaving = useRef(false);
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname,
      [dirty],
    ),
  );

  const { state } = blocker;
  const latest = useRef(blocker);
  useEffect(() => {
    latest.current = blocker;
  });
  useEffect(() => {
    if (state !== 'blocked') return;
    void confirm({
      title: 'Leave without saving?',
      message: 'The changes you made to the settings will be lost.',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Stay on this page',
      tone: 'danger',
    }).then((confirmed) => {
      const { proceed, reset } = latest.current;
      if (confirmed) proceed?.();
      else reset?.();
    });
  }, [state, confirm]);

  useEffect(() => {
    if (!dirty) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);

  return useCallback(() => {
    leaving.current = true;
  }, []);
}
