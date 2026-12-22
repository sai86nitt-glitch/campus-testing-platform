import { CircleCheck, CircleMinus, CircleX, TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button, Card, Spinner } from '../../components/ui';
import { cn } from '../../lib/cn';
import { formatTime } from '../../lib/format';
import { checkSummary, type CheckLine, type CheckStatus } from './systemCheck';

const LOOKS: Record<CheckStatus, { word: string; tone: string; Icon: LucideIcon | null }> = {
  pass: { word: 'Passed', tone: 'text-success-ink', Icon: CircleCheck },
  fail: { word: 'Not met', tone: 'text-danger-ink', Icon: CircleX },
  warning: { word: 'Warning', tone: 'text-warning-ink', Icon: TriangleAlert },
  checking: { word: 'Checking', tone: 'text-ink-secondary', Icon: null },
  skipped: { word: 'Not checked', tone: 'text-ink-muted', Icon: CircleMinus },
};

export function SystemCheckCard({
  lines,
  checkedAt,
  onCheckAgain,
}: {
  lines: CheckLine[];
  checkedAt: number;
  onCheckAgain: () => void;
}) {
  return (
    <Card
      title="System check"
      description="Whether this computer and browser can run the test."
      actions={
        <Button size="sm" onClick={onCheckAgain}>
          Check again
        </Button>
      }
    >
      <ul className="divide-y divide-line border-y border-line">
        {lines.map(({ id, label, status, message }) => {
          const { word, tone, Icon } = LOOKS[status];
          return (
            <li key={id} className="flex items-start gap-3 py-3">
              {Icon ? (
                <Icon aria-hidden className={cn('mt-0.5 size-4.5 shrink-0', tone)} />
              ) : (
                <Spinner className={cn('mt-0.5 size-4.5', tone)} />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className="font-medium">{label}</span>
                  <span className={cn('text-[13px] font-medium', tone)}>{word}</span>
                </div>
                <p className="mt-0.5 max-w-prose text-ink-secondary">{message}</p>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p role="status" className="font-medium">
          {checkSummary(lines)}
        </p>
        <p className="text-[13px] text-ink-muted tabular-nums">Last checked at {formatTime(checkedAt)}</p>
      </div>
    </Card>
  );
}
