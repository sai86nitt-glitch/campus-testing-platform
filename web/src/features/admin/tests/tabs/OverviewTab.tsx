import { useState, type ReactNode } from 'react';
import { Check, Minus, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { CANDIDATE_FIELD_LABELS, CANDIDATE_OPTIONAL_FIELDS } from '../../../../../../shared/constants';
import type { TestDetail } from '../../../../../../shared/types';
import { Alert, Button, Card, CopyButton, Field, Input, StatGrid, StatTile } from '../../../../components/ui';
import { downloadUrls } from '../../../../lib/api';
import {
  formatDateTimeZone,
  formatMinutes,
  formatNumber,
  formatPercent,
  formatScore,
  plural,
} from '../../../../lib/format';
import { PublishBlockers } from '../PublishBlockers';
import { StatusDialog } from '../StatusDialog';
import { TestGate } from '../useTest';
import {
  countsViolations,
  joinWords,
  PROCTORING_RULES,
  testPhase,
  violationLimitText,
  windowText,
} from '../wording';

export default function OverviewTab() {
  return <TestGate>{(test) => <Overview test={test} />}</TestGate>;
}

const textLink = 'rounded-sm font-medium text-accent-strong underline';

function Overview({ test }: { test: TestDetail }) {
  const { questionCounts: counts } = test;
  const byType = [
    counts.mcq > 0 && `${formatNumber(counts.mcq)}\u00a0multiple\u00a0choice`,
    counts.subjective > 0 && `${formatNumber(counts.subjective)}\u00a0written`,
    counts.coding > 0 && `${formatNumber(counts.coding)}\u00a0coding`,
  ].filter((part) => part !== false);

  return (
    <div className="space-y-6">
      <StatusCard test={test} />
      <StatGrid>
        <StatTile
          label="Questions"
          value={formatNumber(counts.total)}
          detail={byType.length > 0 ? byType.join(', ') : 'None yet'}
        />
        <StatTile
          label="Total marks"
          value={formatScore(test.totalMarks)}
          detail={test.passPercent === null ? 'No pass mark' : `Pass mark ${formatPercent(test.passPercent)}`}
        />
        <StatTile label="Duration" value={formatMinutes(test.durationMinutes)} detail="for each candidate" />
        <StatTile
          label="Registered"
          value={formatNumber(test.candidateCount)}
          detail={
            test.candidateCount === 0
              ? 'Nobody yet'
              : `${plural(test.candidateCount - test.startedCount, 'has', 'have')} not started`
          }
        />
        <StatTile
          label="Started"
          value={formatNumber(test.startedCount)}
          detail={
            test.startedCount === 0 ? 'Nobody yet' : `${formatNumber(test.inProgressCount)} taking it now`
          }
        />
        <StatTile
          label="Submitted"
          value={formatNumber(test.submittedCount)}
          detail={
            test.submittedCount > 0 ? (
              <Link to="results" className={textLink}>
                See results
              </Link>
            ) : (
              'None yet'
            )
          }
        />
      </StatGrid>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        {test.accessMode === 'open' ? <OpenAccessCard test={test} /> : <InviteAccessCard test={test} />}
        <ProctoringCard test={test} />
      </div>
    </div>
  );
}

// ───────────────────────────── status ─────────────────────────────

function StatusCard({ test }: { test: TestDetail }) {
  const [movingToDraft, setMovingToDraft] = useState(false);
  const blocked = test.publishBlockers.length > 0;
  const { title, description } = statusText(test);
  const body = blocked ? (
    <div className="space-y-3">
      {test.status === 'published' && (
        <Alert tone="danger">
          This test is published, but candidates who start it now cannot take it properly. Fix the following,
          or close the test until it is fixed.
        </Alert>
      )}
      <PublishBlockers testId={test.id} blockers={test.publishBlockers} />
    </div>
  ) : test.status === 'draft' ? (
    <ul className="space-y-2">
      <CheckItem done>
        {plural(test.questionCounts.total, 'question')}
        {test.questionCounts.coding > 0 && ', and every coding question has test cases'}
      </CheckItem>
      {test.accessMode === 'invite' && (
        <CheckItem done={test.candidateCount > 0}>
          {test.candidateCount > 0 ? (
            `${plural(test.candidateCount, 'candidate')} added`
          ) : (
            <>
              No candidates yet.{' '}
              <Link to="candidates" className={textLink}>
                Add candidates
              </Link>{' '}
              before or after publishing.
            </>
          )}
        </CheckItem>
      )}
    </ul>
  ) : null;
  // The API refuses to take a test back once somebody has started it.
  const canGoBack = test.status !== 'draft' && !test.hasAttempts;

  return (
    <>
      <Card
        title={title}
        description={description}
        padded={body !== null}
        actions={
          canGoBack && (
            <Button size="sm" onClick={() => setMovingToDraft(true)}>
              Move back to draft
            </Button>
          )
        }
      >
        {body}
      </Card>
      {movingToDraft && <StatusDialog test={test} next="draft" onClose={() => setMovingToDraft(false)} />}
    </>
  );
}

function CheckItem({ done, children }: { done: boolean; children: ReactNode }) {
  const Icon = done ? Check : TriangleAlert;
  return (
    <li className="flex items-start gap-2.5">
      <Icon
        aria-hidden
        className={`mt-0.5 size-4 shrink-0 ${done ? 'text-success-ink' : 'text-warning-ink'}`}
      />
      <span>{children}</span>
    </li>
  );
}

function statusText(test: TestDetail): { title: string; description: ReactNode } {
  const stillTaking =
    test.inProgressCount > 0
      ? ` ${plural(test.inProgressCount, 'candidate is', 'candidates are')} still taking it and can finish.`
      : '';
  switch (testPhase(test)) {
    case 'draft':
      return test.publishBlockers.length > 0
        ? {
            title: 'Not ready to publish',
            description: 'This test is a draft that candidates cannot see. Before you can publish it:',
          }
        : {
            title: 'Ready to publish',
            description: 'This test is a draft that candidates cannot see. Publish it to let them start.',
          };
    case 'scheduled':
      return {
        title: `Candidates can start from ${formatDateTimeZone(test.startsAt)}`,
        description:
          test.endsAt === null
            ? 'There is no last moment to start. Close the test when the drive is over.'
            : `The last moment to start is ${formatDateTimeZone(test.endsAt)}.`,
      };
    case 'ended':
      return {
        title: 'Nobody can start: the start window has ended',
        description: (
          <>
            The last moment to start was {formatDateTimeZone(test.endsAt)}.{stillTaking} To let more
            candidates in,{' '}
            <Link to="settings#access" className={textLink}>
              change the start window
            </Link>
            .
          </>
        ),
      };
    case 'closed':
      return {
        title: 'Closed: nobody can start this test',
        description: `Re-open it to let candidates start again.${stillTaking}`,
      };
    case 'open':
      return {
        title: 'Candidates can start now',
        description:
          test.endsAt === null
            ? 'There is no last moment to start. Close the test when the drive is over.'
            : `The last moment to start is ${formatDateTimeZone(test.endsAt)}. Everyone who starts by then gets the full time.`,
      };
  }
}

// ───────────────────────────── how candidates get in ─────────────────────────────

const notOpenYet = (test: TestDetail, what: string) =>
  test.status === 'draft' && (
    <Alert tone="info">
      You can send {what} now, but candidates cannot start until you publish the test.
    </Alert>
  );

function OpenAccessCard({ test }: { test: TestDetail }) {
  const { candidateFields } = test.settings;
  const asked = [
    'Name',
    'email',
    ...CANDIDATE_OPTIONAL_FIELDS.filter((field) => candidateFields[field] !== 'hidden').map(
      (field) =>
        CANDIDATE_FIELD_LABELS[field].toLowerCase() +
        (candidateFields[field] === 'optional' ? ' (optional)' : ''),
    ),
  ];
  return (
    <Card
      title="How candidates get in"
      description="Open link: candidates register themselves on the page behind this link."
    >
      <div className="space-y-4">
        <Field label="Share link">
          <CopyRow value={test.shareUrl} label="Copy link" />
        </Field>
        {test.accessCode ? (
          <Field label="Access code" hint="Candidates have to type it to register. Announce it in the room.">
            <CopyRow value={test.accessCode} label="Copy code" />
          </Field>
        ) : (
          <div>
            <p className="font-medium">Access code</p>
            <p className="mt-1 text-ink-secondary">
              None, so anyone who gets the link can register.{' '}
              <Link to="settings#access" className={textLink}>
                Set an access code
              </Link>
            </p>
          </div>
        )}
        <Facts
          facts={[
            ['When they can start', windowText(test, { zone: true })],
            ['Registration asks for', joinWords(asked)],
          ]}
        />
        {notOpenYet(test, 'the link')}
      </div>
    </Card>
  );
}

function InviteAccessCard({ test }: { test: TestDetail }) {
  return (
    <Card
      title="How candidates get in"
      description="Invite-only: only people you add can take the test."
      footer={
        <>
          {test.candidateCount > 0 && (
            <Button href={downloadUrls.candidateLinksExport(test.id)} download>
              Export links
            </Button>
          )}
          <Button to="candidates">{test.candidateCount > 0 ? 'Go to candidates' : 'Add candidates'}</Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-ink-secondary">
          Each candidate has a personal link that opens the test for them, without a password. Add candidates
          on the Candidates tab, then copy their links one by one or export all links to Excel for a mail
          merge. This tool does not send emails.
        </p>
        <Facts facts={[['When they can start', windowText(test, { zone: true })]]} />
        {test.candidateCount > 0 && notOpenYet(test, 'the links')}
      </div>
    </Card>
  );
}

function CopyRow({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex gap-2">
      <Input readOnly value={value} onFocus={(event) => event.target.select()} />
      <CopyButton value={value} label={label} className="w-30" />
    </div>
  );
}

function Facts({ facts }: { facts: [label: string, value: string][] }) {
  return (
    <dl className="space-y-3">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt className="font-medium">{label}</dt>
          <dd className="mt-0.5 text-ink-secondary">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ───────────────────────────── proctoring ─────────────────────────────

function ProctoringCard({ test }: { test: TestDetail }) {
  const { proctoring } = test.settings;
  const on = PROCTORING_RULES.filter(({ rule }) => proctoring[rule]);
  const off = PROCTORING_RULES.filter(({ rule }) => !proctoring[rule]);
  return (
    <Card
      title="Proctoring rules"
      actions={
        <Link to="settings#proctoring" className="rounded-sm font-medium text-accent-strong hover:underline">
          Change rules
        </Link>
      }
    >
      <ul className="space-y-2.5">
        {on.map(({ rule, summary }) => (
          <li key={rule} className="flex items-start gap-2.5">
            <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success-ink" />
            <span>{summary}</span>
          </li>
        ))}
        {on.length === 0 && <li className="text-ink-secondary">All rules are off for this test.</li>}
        {countsViolations(proctoring) && (
          <li className="flex items-start gap-2.5">
            <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success-ink" />
            <span>{violationLimitText(proctoring.maxViolations)}</span>
          </li>
        )}
      </ul>
      {on.length > 0 && off.length > 0 && (
        <p className="mt-4 flex items-start gap-2.5 text-ink-muted">
          <Minus aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>Off: {joinWords(off.map(({ label }) => label.toLowerCase()))}.</span>
        </p>
      )}
      <p className="mt-4 border-t border-line pt-4 text-[13px] text-ink-muted">
        These rules record what the browser can see. They cannot see a phone, another person in the room or a
        remote-desktop tool, so keep an invigilator in the room when it matters.
      </p>
    </Card>
  );
}
