import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CircleX, Lock, Unlink, WifiOff } from 'lucide-react';
import { useLocation, useParams } from 'react-router';
import type { CandidateHome } from '../../../../shared/types';
import { Button, LoadingArea } from '../../components/ui';
import { api, isApiError } from '../../lib/api';
import { errorMessage } from '../../lib/forms';
import { formatDateTimeZone } from '../../lib/format';
import { queryKeys } from '../../lib/queryClient';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { CheckAgain } from './CheckAgain';
import { InProgress } from './InProgress';
import { MessageScreen } from './MessageScreen';
import { NotStarted } from './NotStarted';
import { forgetPersonalLink, landingPath, shareTokenOf } from './personalLink';
import { preloadExamPage } from './preloadExam';
import { refetchWhenDue, untilHomeChange } from './refresh';
import { Submitted } from './Submitted';
import { useStartExam } from './useStartExam';

export default function CandidateHomePage() {
  const { inviteToken = '' } = useParams();
  return <Home key={inviteToken} inviteToken={inviteToken} />;
}

function Home({ inviteToken }: { inviteToken: string }) {
  const location = useLocation();
  const justRegistered = (location.state as { justRegistered?: boolean } | null)?.justRegistered === true;
  const [shareToken] = useState(() => shareTokenOf(inviteToken));
  const query = useQuery({
    queryKey: queryKeys.candidateHome(inviteToken),
    queryFn: ({ signal }) => api('GET /api/candidate/:inviteToken', { params: { inviteToken }, signal }),
    // Never show a remembered state: someone who comes back from the exam must not see "Start" again.
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: refetchWhenDue(untilHomeChange),
    refetchIntervalInBackground: true,
  });
  const invalidLink = isApiError(query.error, 'not_found');
  useEffect(() => {
    // Otherwise the share link would lead here again and again.
    if (invalidLink && shareToken) forgetPersonalLink(shareToken);
  }, [invalidLink, shareToken]);

  if (invalidLink) return <InvalidLink shareToken={shareToken} />;
  if (query.data) {
    return (
      <HomeState
        home={query.data}
        inviteToken={inviteToken}
        shareToken={shareToken}
        justRegistered={justRegistered}
        receivedAt={query.dataUpdatedAt}
        refreshing={query.isFetching}
        onRefresh={query.refetch}
      />
    );
  }
  if (query.isError) {
    return (
      <MessageScreen
        role="alert"
        icon={isApiError(query.error, 'network_error') ? WifiOff : CircleX}
        title="Your test page could not be loaded"
        action={
          <Button variant="primary" loading={query.isFetching} onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      >
        <p>{errorMessage(query.error)}</p>
      </MessageScreen>
    );
  }
  return <LoadingArea label="Loading your test page" />;
}

function HomeState({
  home,
  inviteToken,
  shareToken,
  justRegistered,
  receivedAt,
  refreshing,
  onRefresh,
}: {
  home: CandidateHome;
  inviteToken: string;
  shareToken: string | null;
  justRegistered: boolean;
  receivedAt: number;
  refreshing: boolean;
  onRefresh: () => unknown;
}) {
  const { test, attemptState } = home;
  useDocumentTitle(test.title);
  // Held here, above the states: a refused start can turn "Start" into "Resume", and the reason must survive.
  const refresh = useCallback(() => void onRefresh(), [onRefresh]);
  const exam = useStartExam({ inviteToken, proctoring: test.proctoring, onRefused: refresh });

  const willTakeTest =
    attemptState === 'in_progress' || (attemptState === 'not_started' && test.availability.open);
  useEffect(() => {
    if (willTakeTest) preloadExamPage();
  }, [willTakeTest]);

  if (attemptState === 'submitted') return <Submitted home={home} shareToken={shareToken} />;
  if (attemptState === 'in_progress')
    return <InProgress home={home} inviteToken={inviteToken} receivedAt={receivedAt} exam={exam} />;
  if (test.availability.open || test.availability.reason === 'not_started_yet') {
    return (
      <NotStarted
        home={home}
        inviteToken={inviteToken}
        receivedAt={receivedAt}
        justRegistered={justRegistered}
        shareToken={shareToken}
        exam={exam}
      />
    );
  }

  const checkAgain = <CheckAgain checking={refreshing} checkedAt={receivedAt} onCheck={onRefresh} />;
  const greeting = `Hello, ${home.candidate.name}.`;
  switch (test.availability.reason) {
    case 'not_published':
      return (
        <MessageScreen
          icon={CalendarClock}
          eyebrow={test.title}
          title="This test is not open yet"
          action={checkAgain}
        >
          <p>
            {greeting} Your personal link works, but the organisers have not opened the test. Keep the link
            and ask them when the test starts.
          </p>
        </MessageScreen>
      );
    case 'window_closed':
      return (
        <MessageScreen
          icon={Lock}
          eyebrow={test.title}
          title="The time to start this test is over"
          action={checkAgain}
        >
          <p>
            {greeting} The test had to be started before {formatDateTimeZone(test.endsAt)}, and you had not
            started it by then. If you think this is a mistake, contact the organisers.
          </p>
        </MessageScreen>
      );
    case 'closed':
      return (
        <MessageScreen icon={Lock} eyebrow={test.title} title="This test is closed" action={checkAgain}>
          <p>
            {greeting} The organisers have closed the test, and you had not started it by then. If you think
            this is a mistake, contact them.
          </p>
        </MessageScreen>
      );
  }
}

function InvalidLink({ shareToken }: { shareToken: string | null }) {
  return (
    <MessageScreen
      icon={Unlink}
      title="This personal link does not work"
      action={
        shareToken && (
          <Button variant="primary" to={landingPath(shareToken)}>
            Register for the test
          </Button>
        )
      }
    >
      {shareToken ? (
        <p>
          Your earlier registration in this browser no longer exists. The organisers may have removed it. You
          can register again, or ask them for help.
        </p>
      ) : (
        <p>
          The link may be incomplete, or it may have been replaced. Open the complete link you were sent. If
          it still does not work, ask the organisers for your personal link.
        </p>
      )}
    </MessageScreen>
  );
}
