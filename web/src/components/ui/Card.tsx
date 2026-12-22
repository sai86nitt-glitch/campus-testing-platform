import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface CardProps {
  title?: ReactNode;
  description?: ReactNode;
  /** Buttons at the right end of the header. */
  actions?: ReactNode;
  /** Below a hairline; form buttons go here. */
  footer?: ReactNode;
  /** False lets a table or list run to the edges. */
  padded?: boolean;
  className?: string;
  children?: ReactNode;
}

/** A bordered white panel, optionally with a header and footer. Do not nest cards. */
export function Card({ title, description, actions, footer, padded = true, className, children }: CardProps) {
  const hasHeader = title != null || description != null || actions != null;
  return (
    <section className={cn('min-w-0 rounded-lg border border-line bg-surface', className)}>
      {hasHeader && (
        <div className={cn('flex flex-wrap items-start gap-x-4 gap-y-3 px-5 pt-4', padded ? 'pb-0' : 'pb-4')}>
          <div className="min-w-0 flex-1">
            {title && <h2 className="font-semibold">{title}</h2>}
            {description && <p className="mt-0.5 text-ink-secondary">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children != null && (
        <div className={cn(padded && 'p-5', padded && hasHeader && 'pt-4')}>{children}</div>
      )}
      {footer && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3.5">
          {footer}
        </div>
      )}
    </section>
  );
}
