import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link, type To } from 'react-router';
import { useDocumentTitle } from '../../lib/useDocumentTitle';

export interface PageHeaderProps {
  title: ReactNode;
  /** Browser tab title. Defaults to `title` when that is a string. */
  documentTitle?: string;
  description?: ReactNode;
  /** Link to the parent page, above the title. */
  back?: { to: To; label: string };
  /** Badges and other small facts next to the title. */
  meta?: ReactNode;
  /** Buttons on the right; the primary one last. */
  actions?: ReactNode;
  /** Replaces the default bottom margin (mb-6). */
  className?: string;
}

/** The page's only <h1>. Also names the browser tab. */
export function PageHeader({
  title,
  documentTitle,
  description,
  back,
  meta,
  actions,
  className = 'mb-6',
}: PageHeaderProps) {
  useDocumentTitle(documentTitle ?? (typeof title === 'string' ? title : null));
  return (
    <header className={className}>
      {back && (
        <Link
          to={back.to}
          className="mb-2 inline-flex items-center gap-1.5 rounded-md text-[13px] text-ink-secondary hover:text-ink"
        >
          <ArrowLeft aria-hidden className="size-3.5" />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 text-xl leading-7 font-semibold tracking-tight break-words">{title}</h1>
            {meta}
          </div>
          {description && <div className="mt-1 max-w-3xl text-ink-secondary">{description}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
