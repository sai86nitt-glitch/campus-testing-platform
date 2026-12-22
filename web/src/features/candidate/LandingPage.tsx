import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CircleX, Lock, Mail, Unlink, WifiOff } from 'lucide-react';
import { Navigate, useNavigate, useParams } from 'react-router';
import type { PublicTestInfo } from '../../../../shared/types';
import { Alert, Button, Card, LoadingArea } from '../../components/ui';
import { api, isApiError } from '../../lib/api';
import { errorMessage } from '../../lib/forms';
import { formatDateTimeZone, formatMinutes, plural } from '../../lib/format';
import { queryKeys } from '../../lib/queryClient';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { CheckAgain } from './CheckAgain';
import { Facts, type Fact } from './Facts';
import { MessageScreen } from './MessageScreen';
import { PhoneNotice } from './PhoneNotice';
import { candidateHomePath, recallPersonalLink, rememberPersonalLink } from './personalLink';
import { refetchWhenDue, untilWindowChange } from './refresh';
import { RegistrationForm } from './RegistrationForm';
import { equipmentFact, questionKinds, totalQuestions, windowText } from './wording';

export default function LandingPage() {
  const { shareToken = '' } = useParams();
  // Keyed: another share link is another test with its own form and its own remembered link.
  return <Landing key={shareToken} shareToken={shareToken} />;
}

function Landing({ shareToken }: { shareToken: string }) {
  const navigate = useNavigate();
  // Read once: registering stores the link too, and that must not race with the navigation below.
  const [remembered] = useState(() => recallPersonalLink(shareToken));
  const query = useQuery({
    queryKey: queryKeys.publicTest(shareToken),
    queryFn: ({ signal }) => api('GET /api/public/tests/:shareToken', { params: { shareToken }, signal }),
    enabled: remembered === null,
    refetchInterval: refetchWhenDue((data: { test: PublicTestInfo }) => untilWindowChange(data.test)),
    refetchIntervalInBackground: true,
  });

  if (remembered !== null) return <Navigate to={candidateHomePath(remembered)} replace />;
  if (!query.data) {
    if (query.isError)
      return <LoadFailed error={query.error} retrying={query.isFetching} onRetry={query.refetch} />;
    return <LoadingArea label="Loading the test" />;
  }
  // A failed refresh keeps the page, except when the test itself is gone.
  if (isApiError(query.error, 'not_found')) return <LoadFailed error={query.error} />;

  const { test } = query.data;
  const checkAgain = (
    <CheckAgain checking={query.isFetching} checkedAt={query.dataUpdatedAt} onCheck={query.refetch} />
  );
  if (test.accessMode === 'invite') {
    return (
      <MessageScreen icon={Mail} eyebrow={test.title} title="This test is by invitation only">
        <p>
          You cannot register here. Open the personal link the organisers sent you. If you do not have one,
          ask them for it.
        </p>
      </MessageScreen>
    );
  }
  if (!test.availability.open) {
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
              The organisers have not opened it for registration. Check with them when it opens, then try
              again.
            </p>
          </MessageScreen>
        );
      case 'closed':
      case 'window_closed':
        return (
          <MessageScreen icon={Lock} eyebrow={test.title} title="This test is closed">
            <p>
              {test.availability.reason === 'window_closed' && test.endsAt != null
                ? `It could be started until ${formatDateTimeZone(test.endsAt)}.`
                : 'The organisers have closed it, so new candidates cannot register.'}
            </p>
            <p>
              If you have already started the test, open your personal link to continue. Otherwise contact the
              organisers.
            </p>
          </MessageScreen>
        );
      case 'not_started_yet':
        break;
    }
  }

  return (
    <OpenTest
      test={test}
      shareToken={shareToken}
      onTestChanged={() => void query.refetch()}
      onRegistered={(inviteToken) => {
        rememberPersonalLink(shareToken, inviteToken);
        // Replaced, so that Back does not lead to a form that has already been sent.
        void navigate(candidateHomePath(inviteToken), { replace: true, state: { justRegistered: true } });
      }}
    />
  );
}

function OpenTest({
  test,
  shareToken,
  onRegistered,
  onTestChanged,
}: {
  test: PublicTestInfo;
  shareToken: string;
  onRegistered: (inviteToken: string) => void;
  onTestChanged: () => void;
}) {
  useDocumentTitle(test.title);
  const window = windowText(test);
  const facts: Fact[] = [
    {
      label: 'Time',
      value: formatMinutes(test.durationMinutes),
      detail: 'Counted from the moment you start. It cannot be paused.',
    },
    {
      label: 'Questions',
      value: plural(totalQuestions(test.questionCounts), 'question'),
      detail: questionKinds(test.questionCounts),
    },
    ...(window
      ? [
          {
            label: 'When',
            value: window,
            detail: 'You get the full time even if you start just before the end.',
          },
        ]
      : []),
    equipmentFact(test.proctoring),
  ];
  const upcoming = !test.availability.open;
  return (
    <>
      <header className="mb-6">
        <h1 className="text-2xl leading-8 font-semibold tracking-tight break-words">{test.title}</h1>
        {test.description && (
          <p className="mt-2 max-w-prose break-words whitespace-pre-wrap text-ink-secondary">
            {test.description}
          </p>
        )}
      </header>
      <div className="space-y-6">
        <PhoneNotice proctoring={test.proctoring} registering />
        {upcoming && (
          <Alert title={`This test opens on ${formatDateTimeZone(test.startsAt)}`}>
            Register now. Then open your personal page again at that time to start the test.
          </Alert>
        )}
        <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <Card title="About this test">
            <Facts facts={facts} stacked />
          </Card>
          <RegistrationForm
            shareToken={shareToken}
            test={test}
            onRegistered={onRegistered}
            onTestChanged={onTestChanged}
          />
        </div>
      </div>
    </>
  );
}

function LoadFailed({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying?: boolean;
  onRetry?: () => unknown;
}) {
  if (isApiError(error, 'not_found')) {
    return (
      <MessageScreen icon={Unlink} title="This test link does not work">
        <p>
          The link may be incomplete, or the test may have been removed. Open the complete link you were
          given. If it still does not work, ask the organisers for a new one.
        </p>
      </MessageScreen>
    );
  }
  return (
    <MessageScreen
      role="alert"
      icon={isApiError(error, 'network_error') ? WifiOff : CircleX}
      title="The test could not be loaded"
      action={
        <Button variant="primary" loading={retrying} onClick={() => onRetry?.()}>
          Try again
        </Button>
      }
    >
      <p>{errorMessage(error)}</p>
    </MessageScreen>
  );
}
