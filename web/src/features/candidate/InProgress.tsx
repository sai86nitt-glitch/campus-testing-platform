import type { CandidateHome } from '../../../../shared/types';
import { Alert, Button, Card, CopyButton } from '../../components/ui';
import { formatClock } from '../../lib/format';
import { personalUrl } from './PersonalLink';
import { PhoneNotice } from './PhoneNotice';
import { StartError } from './StartError';
import { checkLines } from './systemCheck';
import { SystemCheckCard } from './SystemCheckCard';
import { useNow } from './useNow';
import type { useStartExam } from './useStartExam';
import { useDeviceCheck } from './useSystemCheck';

export function InProgress({
  home,
  inviteToken,
  receivedAt,
  exam,
}: {
  home: CandidateHome;
  inviteToken: string;
  receivedAt: number;
  exam: ReturnType<typeof useStartExam>;
}) {
  const { candidate, test } = home;
  const now = useNow();
  const remainingMs = Math.max(0, (home.remainingMs ?? 0) - Math.max(0, now - receivedAt));
  const device = useDeviceCheck(test.proctoring);
  const timeIsUp = remainingMs === 0;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl leading-8 font-semibold tracking-tight break-words">
          Welcome back, {candidate.name}
        </h1>
        <p className="mt-1 break-words text-ink-secondary">
          {timeIsUp ? 'The time for ' : 'You have started '}
          <strong className="font-medium text-ink">{test.title}</strong>
          {timeIsUp ? ' is over.' : ' and have not submitted it yet.'}
        </p>
      </header>

      {timeIsUp ? (
        <Alert role="status" title="Your time is up">
          Your saved answers are being submitted. This page shows the confirmation in a moment.
        </Alert>
      ) : (
        <>
          <PhoneNotice proctoring={test.proctoring}>
            <CopyButton
              value={personalUrl(inviteToken)}
              label="Copy personal link"
              size="sm"
              className="mt-3 flex"
            />
          </PhoneNotice>
          <Card>
            <p className="text-ink-secondary">Time left</p>
            <p role="timer" className="text-3xl font-semibold tracking-tight tabular-nums">
              {formatClock(remainingMs)}
            </p>
            <p className="mt-2 max-w-prose text-ink-secondary">
              The timer has kept running while you were away. The answers saved so far are still there. If the
              test is open in another window or on another device, it stops there when you resume here.
            </p>
            <div className="mt-5 space-y-5">
              <StartError error={exam.error} />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button
                  variant="primary"
                  size="lg"
                  disabled={!device.check.ok}
                  loading={exam.starting}
                  onClick={() => {
                    if (device.recheck().ok) exam.start();
                  }}
                >
                  {exam.starting ? 'Resuming the test' : 'Resume the test'}
                </Button>
                {!device.check.ok && (
                  <p className="text-ink-secondary">
                    The system check below must pass before you can resume.
                  </p>
                )}
              </div>
            </div>
          </Card>
          {!device.check.ok && (
            <SystemCheckCard
              lines={checkLines(device.check, null)}
              checkedAt={device.checkedAt}
              onCheckAgain={device.recheck}
            />
          )}
        </>
      )}
    </div>
  );
}
