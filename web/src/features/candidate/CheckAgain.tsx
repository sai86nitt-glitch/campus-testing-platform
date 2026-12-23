import { Button } from '../../components/ui';
import { formatTime } from '../../lib/format';

/** Asks the server again. The time shows that something happened even when the answer is the same. */
export function CheckAgain({
  checking,
  checkedAt,
  onCheck,
}: {
  checking: boolean;
  checkedAt: number;
  onCheck: () => unknown;
}) {
  return (
    <>
      <Button loading={checking} onClick={() => onCheck()}>
        Check again
      </Button>
      <p role="status" className="text-[13px] text-ink-muted tabular-nums">
        Last checked at {formatTime(checkedAt)}
      </p>
    </>
  );
}
