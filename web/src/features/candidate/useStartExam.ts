import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ProctoringSettings } from '../../../../shared/types';
import { requestFullscreen, startExam } from '../exam/engine';
import { examPath } from './personalLink';

/**
 * Start and Resume (the same hand-over, web/src/features/exam/engine/README.md section 1): fullscreen from the
 * click itself, then the API, then the exam page.
 */
export function useStartExam({
  inviteToken,
  proctoring,
  onRefused,
}: {
  inviteToken: string;
  proctoring: ProctoringSettings;
  onRefused: () => void;
}): { start: () => void; starting: boolean; error: unknown } {
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const start = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setStarting(true);
    setError(null);
    const begin = async () => {
      // Before any other await: the browser allows fullscreen only during the click. When it refuses, the exam
      // page asks again, so the answer does not matter here.
      if (proctoring.requireFullscreen) await requestFullscreen();
      try {
        await startExam(inviteToken);
        // `starting` stays true while the exam page loads.
        if (mounted.current) await navigate(examPath(inviteToken));
        else leaveFullscreen();
      } catch (reason) {
        leaveFullscreen();
        busy.current = false;
        setStarting(false);
        setError(reason);
        // The state may have changed, or the attempt may exist although the answer was lost on the way.
        onRefused();
      }
    };
    void begin();
  }, [inviteToken, navigate, onRefused, proctoring.requireFullscreen]);

  return { start, starting, error };
}

function leaveFullscreen(): void {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
}
