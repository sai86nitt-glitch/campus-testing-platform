import type { ReactNode } from 'react';
import type { AttemptReport } from '../../../../../shared/types';
import { IntegrityBadge } from '../../../components/StatusBadges';
import { Card } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import { formatDuration, formatNumber } from '../../../lib/format';
import { eventTotals, integrityReasons, rulesOff } from './wording';

/** The rating, what led to it, and how far it can be trusted. */
export function IntegrityCard({ report }: { report: AttemptReport }) {
  const { attempt, events, test } = report;
  const totals = eventTotals(events);
  const off = rulesOff(test.settings.proctoring);
  return (
    <Card title="Integrity" actions={<IntegrityBadge rating={attempt.integrity} />}>
      <ul className="list-disc space-y-1 pl-5">
        {integrityReasons(attempt).map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>

      <dl className="mt-4 divide-y divide-line border-y border-line">
        <Row
          label="Time away from the test"
          value={formatDuration(attempt.awayMs)}
          strong={attempt.awayMs > 0}
        />
        {totals.map((total) => (
          <Row
            key={total.type}
            label={total.label}
            tone={total.severity === 'violation' ? 'bg-danger' : 'bg-warning'}
            toneLabel={total.severity === 'violation' ? 'Violation' : 'Warning'}
            value={
              <>
                {total.totalMs !== null && total.totalMs > 0 && (
                  <span className="mr-3 font-normal text-ink-muted">{formatDuration(total.totalMs)}</span>
                )}
                {formatNumber(total.count)}&times;
              </>
            }
            strong
          />
        ))}
      </dl>

      {off.length > 0 && (
        <p className="mt-3 text-[13px] text-ink-secondary">Not watched in this test: {off.join(', ')}.</p>
      )}
      <p className="mt-3 text-[13px] text-ink-muted">
        These signals show what the browser could see: leaving the page, extra displays, blocked copying and
        pasting. They cannot show a phone, another person in the room, a virtual machine or a remote-control
        tool. They are not proof of cheating either: a notification or a poor connection can cause them. Look
        at the event timeline before you decide.
      </p>
    </Card>
  );
}

function Row({
  label,
  value,
  strong,
  tone,
  toneLabel,
}: {
  label: string;
  value: ReactNode;
  strong?: boolean;
  tone?: string;
  toneLabel?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <dt className="flex min-w-0 items-center gap-2">
        {tone && <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', tone)} />}
        {label}
        {toneLabel && <span className="text-[13px] text-ink-muted">{toneLabel}</span>}
      </dt>
      <dd className={cn('whitespace-nowrap tabular-nums', strong && 'font-medium')}>{value}</dd>
    </div>
  );
}
