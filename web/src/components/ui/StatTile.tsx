import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface StatTileProps {
  label: string;
  value: ReactNode;
  /** Small text under the number, e.g. "of 120 registered". */
  detail?: ReactNode;
  className?: string;
}

/** One key number. Put several in a `<StatGrid>`. */
export function StatTile({ label, value, detail, className }: StatTileProps) {
  return (
    <div className={cn('min-w-0 rounded-lg border border-line bg-surface px-4 py-3.5', className)}>
      <dt className="truncate text-[13px] text-ink-secondary">{label}</dt>
      <dd className="mt-1">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
        {detail && <span className="mt-0.5 block text-[13px] text-ink-muted">{detail}</span>}
      </dd>
    </div>
  );
}

export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-3', className)}>{children}</dl>
  );
}
