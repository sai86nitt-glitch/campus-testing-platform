import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProctoringSettings } from '../../../../shared/types';
import { getPythonRunner } from '../../python/runner';
import { runSystemCheck, type SystemCheckResult } from '../exam/engine';
import type { PythonCheck } from './systemCheck';

/** Runs the engine's system check now, whenever the window regains focus or the screens change, and on demand. */
export function useDeviceCheck(proctoring: ProctoringSettings): {
  check: SystemCheckResult;
  checkedAt: number;
  recheck: () => SystemCheckResult;
} {
  const run = useCallback(() => ({ check: runSystemCheck(proctoring), checkedAt: Date.now() }), [proctoring]);
  const [state, setState] = useState(run);
  const recheck = useCallback(() => {
    const next = run();
    setState(next);
    return next.check;
  }, [run]);

  useEffect(() => {
    recheck();
    // Unplugging a monitor or moving to another one: Chromium reports it on the screen object, which other
    // browsers do not support as an event target.
    const screen = window.screen as Screen & Partial<EventTarget>;
    screen.addEventListener?.('change', recheck);
    window.addEventListener('focus', recheck);
    return () => {
      screen.removeEventListener?.('change', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, [recheck]);

  return { ...state, recheck };
}

/** Loads Python and runs a tiny program. Python then stays loaded for the exam. */
export function usePythonCheck(enabled: boolean): { python: PythonCheck; recheck: () => void } {
  const [python, setPython] = useState<PythonCheck>({ status: 'idle' });
  const latest = useRef(0);

  const recheck = useCallback(() => {
    const id = ++latest.current;
    const runner = getPythonRunner();
    const showLoad = () => {
      if (id !== latest.current) return;
      const load = runner.getLoadState();
      const downloading = load.status === 'loading' && load.progress < 1;
      setPython({ status: 'checking', progress: downloading ? load.progress : null });
    };
    showLoad();
    const unsubscribe = runner.subscribe(showLoad);
    void runner.selfTest().then((result) => {
      unsubscribe();
      // A newer check cancels this one, whose answer would then be "interrupted".
      if (id !== latest.current) return;
      setPython(result.ok ? { status: 'pass' } : { status: 'warning', reason: result.reason });
    });
  }, []);

  useEffect(() => {
    if (!enabled) return;
    recheck();
    return () => {
      latest.current++;
    };
  }, [enabled, recheck]);

  return { python, recheck };
}
