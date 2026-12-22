import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { errorMessage } from '../../lib/forms';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { loadExam, openExamSession, type ExamHandoff, type ExamSession } from './engine';
import { ExamScreen } from './ExamScreen';
import { LoadErrorScreen, LoadingScreen } from './screens/StatusScreens';

type Load =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; inviteToken: string; session: ExamSession };

/**
 * The exam, alone on the screen. The attempt comes from the candidate's home page (Start or Resume) or, after
 * a reload, from the server with the token this tab kept. It is never started here: a start from this page
 * would be recorded as taking the test over from another window.
 */
export default function ExamPage() {
  const { inviteToken = '' } = useParams();
  const navigate = useNavigate();
  const homePath = `/c/${inviteToken}`;
  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const [tries, setTries] = useState(0);
  /**
   * loadExam() hands the result of Start over exactly once. React's StrictMode runs effects twice, so the
   * request is kept here and both runs share it; otherwise the second would count as a reload.
   */
  const request = useRef<{ key: string; promise: Promise<ExamHandoff | null> } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const key = `${inviteToken}#${tries}`;
    if (request.current?.key !== key) request.current = { key, promise: loadExam(inviteToken) };
    request.current.promise.then(
      (handoff) => {
        if (cancelled) return;
        // No usable token in this tab: Start and Resume live on the home page.
        if (!handoff) void navigate(homePath, { replace: true });
        else setLoad({ phase: 'ready', inviteToken, session: openExamSession(handoff, inviteToken) });
      },
      (error: unknown) => {
        if (!cancelled) setLoad({ phase: 'error', message: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [inviteToken, tries, navigate, homePath]);

  const session = load.phase === 'ready' && load.inviteToken === inviteToken ? load.session : null;

  useEffect(() => {
    if (!session) return;
    session.start();
    // Detaches listeners and timers; the attempt itself goes on.
    return () => session.destroy();
  }, [session]);

  useDocumentTitle(session ? session.exam.test.title : 'Your test');

  if (session) return <ExamScreen session={session} homePath={homePath} />;
  if (load.phase === 'error') {
    return (
      <LoadErrorScreen
        message={load.message}
        homePath={homePath}
        onRetry={() => {
          setLoad({ phase: 'loading' });
          setTries((n) => n + 1);
        }}
      />
    );
  }
  return <LoadingScreen />;
}
