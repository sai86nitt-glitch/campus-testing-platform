import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface Fact {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
}

/** Label and value pairs. `stacked` puts the label above its value, for narrow columns. */
export function Facts({ facts, stacked = false }: { facts: Fact[]; stacked?: boolean }) {
  return (
    <dl className="space-y-4">
      {facts.map(({ label, value, detail }) => (
        <div key={label} className={cn(!stacked && 'sm:grid sm:grid-cols-[9rem_1fr] sm:gap-x-6')}>
          <dt className="text-ink-secondary">{label}</dt>
          <dd className="min-w-0 max-w-prose break-words">
            <span className="font-medium">{value}</span>
            {detail && <span className="mt-0.5 block text-ink-secondary">{detail}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
