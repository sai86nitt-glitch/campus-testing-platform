import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '../../../components/ui';
import { formatNumber } from '../../../lib/format';

/** Long lists are split so that sorting, typing in the search box and live updates stay instant. */
export function Pagination({
  page,
  pageSize,
  total,
  noun,
  onPage,
}: {
  /** 1-based. */
  page: number;
  pageSize: number;
  total: number;
  /** Plural, e.g. "candidates". */
  noun: string;
  onPage: (page: number) => void;
}) {
  if (total <= pageSize) return null;
  const pages = Math.ceil(total / pageSize);
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return (
    <nav aria-label={`Pages of ${noun}`} className="mt-3 flex flex-wrap items-center justify-end gap-2">
      <span className="mr-2 text-ink-secondary tabular-nums" role="status">
        {formatNumber(first)}–{formatNumber(last)} of {formatNumber(total)} {noun}
      </span>
      <Button size="sm" icon={ChevronLeft} disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous page
      </Button>
      <Button size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next page
        <ChevronRight aria-hidden className="size-3.5" />
      </Button>
    </nav>
  );
}
