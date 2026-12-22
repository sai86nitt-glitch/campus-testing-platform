import { useId, useState } from 'react';
import type { CandidateHome } from '../../../../shared/types';
import { Markdown } from '../../components/Markdown';
import { Alert, Button, Card, Checkbox, CopyButton } from '../../components/ui';
import { cn } from '../../lib/cn';
import { formatDateTimeZone, formatMinutes, formatScore, plural } from '../../lib/format';
import { Facts, type Fact } from './Facts';
import { AnotherPerson, PersonalLinkReminder, personalUrl, RegisteredNotice } from './PersonalLink';
import { PhoneNotice } from './PhoneNotice';
import { StartError } from './StartError';
import { checkLines } from './systemCheck';
import { SystemCheckCard } from './SystemCheckCard';
import { useNow } from './useNow';
import type { useStartExam } from './useStartExam';
import { useDeviceCheck, usePythonCheck } from './useSystemCheck';
import { questionKinds, rulesOf, totalQuestions, waitText, windowText } from './wording';

/** Before the start. Also shown while waiting for the test to open, so the computer can be checked in time. */
export function NotStarted({
  home,
  inviteToken,
  receivedAt,
  justRegistered,
  shareToken,
  exam,
}: {
  home: CandidateHome;
  inviteToken: string;
  /** When `home` arrived, on this computer's clock. */
  receivedAt: number;
  justRegistered: boolean;
  shareToken: string | null;
  exam: ReturnType<typeof useStartExam>;
}) {
  const { candidate, test } = home;
  const hasCoding = test.questionCounts.coding > 0;
  const device = useDeviceCheck(test.proctoring);
  // Python is a 13 MB download: not on a phone that cannot take the test anyway.
  const wrongDevice = device.check.items.some((item) => item.id === 'desktop' && item.status === 'fail');
  const { python, recheck: recheckPython } = usePythonCheck(hasCoding && !wrongDevice);
  const lines = checkLines(device.check, hasCoding ? python : null);

  const checkAgain = () => {
    device.recheck();
    if (hasCoding && !wrongDevice && python.status !== 'checking') recheckPython();
  };
  const start = () => {
    // Synchronous, so the click still counts for fullscreen afterwards.
    if (device.recheck().ok) exam.start();
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl leading-8 font-semibold tracking-tight break-words">
          Hello, {candidate.name}
        </h1>
        <p className="mt-1 break-words text-ink-secondary">
          This is your personal page for <strong className="font-medium text-ink">{test.title}</strong>.
        </p>
        {test.description && (
          <p className="mt-3 max-w-prose break-words whitespace-pre-wrap text-ink-secondary">
            {test.description}
          </p>
        )}
      </header>

      {justRegistered && <RegisteredNotice inviteToken={inviteToken} />}
      <PhoneNotice proctoring={test.proctoring}>
        {!justRegistered && (
          <CopyButton
            value={personalUrl(inviteToken)}
            label="Copy personal link"
            size="sm"
            className="mt-3 flex"
          />
        )}
      </PhoneNotice>
      {!test.availability.open && (
        <Alert title={`The test opens on ${formatDateTimeZone(test.startsAt)}`}>
          Read the rules and check your computer now. Then come back to this page when the test opens.
        </Alert>
      )}

      <Card title="What to expect">
        <Facts facts={expectations(test)} />
      </Card>

      {test.instructions.trim() && (
        <Card title="Instructions">
          <Markdown className="max-w-prose">{test.instructions}</Markdown>
        </Card>
      )}

      <RulesCard test={test} />

      <SystemCheckCard lines={lines} checkedAt={device.checkedAt} onCheckAgain={checkAgain} />

      {!test.availability.open ? (
        <OpensLater test={test} receivedAt={receivedAt} />
      ) : wrongDevice ? (
        <Card title="Start the test">
          <p>
            You cannot start the test on this device. Open your personal link on a laptop or desktop computer.
          </p>
        </Card>
      ) : (
        <StartCard test={test} checksPassed={device.check.ok} exam={exam} onStart={start} />
      )}

      <div className="space-y-4 border-t border-line pt-5">
        {!justRegistered && <PersonalLinkReminder inviteToken={inviteToken} />}
        {shareToken && <AnotherPerson shareToken={shareToken} question={`Not ${candidate.name}?`} />}
      </div>
    </div>
  );
}

function expectations(test: CandidateHome['test']): Fact[] {
  const count = totalQuestions(test.questionCounts);
  const window = windowText(test);
  return [
    {
      label: 'Time',
      value: formatMinutes(test.durationMinutes),
      detail:
        'The timer starts when you press Start and cannot be paused, not even by closing the page or losing the connection.',
    },
    {
      label: 'Questions',
      value: `${plural(count, 'question')}, ${formatScore(test.totalMarks)} ${test.totalMarks === 1 ? 'mark' : 'marks'} in total`,
      detail: `${questionKinds(test.questionCounts)}. Answer them in any order and change your answers until you submit.`,
    },
    {
      label: 'Saving',
      value: 'Your answers are saved as you work',
      detail: 'If the browser or computer stops, open your personal link again and press Resume.',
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
  ];
}

function RulesCard({ test }: { test: CandidateHome['test'] }) {
  const rules = rulesOf(test.proctoring);
  return (
    <Card title="Rules for this test">
      {rules.length > 0 && (
        <ul className="space-y-4">
          {rules.map((rule) => (
            <li key={rule.id} className="max-w-prose">
              <span className="font-medium">{rule.title}</span>
              <span className="mt-0.5 block text-ink-secondary">{rule.text}</span>
            </li>
          ))}
        </ul>
      )}
      <p
        className={cn('max-w-prose text-ink-secondary', rules.length > 0 && 'mt-5 border-t border-line pt-4')}
      >
        The test {rules.length > 0 && 'also '}records page reloads, lost connections, blocked keyboard
        shortcuts, opening it in a second tab or on another device, and your network (IP) address. It does not
        use your camera or microphone, and it does not record your screen.
      </p>
    </Card>
  );
}

function StartCard({
  test,
  checksPassed,
  exam,
  onStart,
}: {
  test: CandidateHome['test'];
  checksPassed: boolean;
  exam: ReturnType<typeof useStartExam>;
  onStart: () => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const noteId = useId();
  const note = !checksPassed
    ? 'The system check must pass before you can start.'
    : !agreed
      ? 'Tick the box above to start.'
      : `Your ${formatMinutes(test.durationMinutes)} begin when you press the button.${test.proctoring.requireFullscreen ? ' The test opens in fullscreen.' : ''}`;
  return (
    <Card title="Start the test">
      <div className="space-y-5">
        <Checkbox
          checked={agreed}
          onCheckedChange={setAgreed}
          disabled={exam.starting}
          className="max-w-prose"
          label="I will take this test myself, without help from other people or from anything the instructions do not allow. I have read the rules and know that the events listed there are recorded and shown to the organisers."
        />
        <StartError error={exam.error} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            variant="primary"
            size="lg"
            disabled={!checksPassed || !agreed}
            loading={exam.starting}
            aria-describedby={noteId}
            onClick={onStart}
          >
            {exam.starting ? 'Starting the test' : 'Start the test'}
          </Button>
          <p id={noteId} className="text-ink-secondary">
            {note}
          </p>
        </div>
      </div>
    </Card>
  );
}

function OpensLater({ test, receivedAt }: { test: CandidateHome['test']; receivedAt: number }) {
  const now = useNow();
  if (test.startsAt == null) return null;
  // Counted from the server's clock at the time of the answer; the computer's own clock may be wrong.
  const wait = test.startsAt - test.serverNow - Math.max(0, now - receivedAt);
  return (
    <Card title="Start the test">
      <p>
        The test opens on <span className="font-medium">{formatDateTimeZone(test.startsAt)}</span>,{' '}
        {waitText(wait)}.
      </p>
      <p className="mt-1 text-ink-secondary">
        The Start button appears here at that time. You do not have to reload the page.
      </p>
    </Card>
  );
}
