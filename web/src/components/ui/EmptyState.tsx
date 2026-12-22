import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../lib/cn';
import { errorMessage } from '../../lib/forms';
import { Button } from './Button';

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: ReactNode;
  /** Why it is empty and what to do next. */
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-14 text-center', className)}>
      {Icon && <Icon aria-hidden className="mb-3 size-6 text-ink-muted" strokeWidth={1.75} />}
      <h2 className="font-semibold">{title}</h2>
      {description && <p className="mt-1 max-w-md text-ink-secondary">{description}</p>}
      {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

/** For a query that failed: says what happened and offers another try. */
export function ErrorState({
  title,
  error,
  onRetry,
  className,
}: {
  /** What could not be loaded: "Could not load the team". */
  title: string;
  error: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div role="alert">
      <EmptyState
        title={title}
        description={errorMessage(error)}
        action={onRetry && <Button onClick={onRetry}>Try again</Button>}
        className={className}
      />
    </div>
  );
}
