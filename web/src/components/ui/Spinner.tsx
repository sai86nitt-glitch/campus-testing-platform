import { cn } from '../../lib/cn';

/** Decorative unless `label` is given; inside a button or next to loading text leave the label out. */
export function Spinner({ className = 'size-4', label }: { className?: string; label?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={cn('shrink-0 animate-spin', className)}
      {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" className="opacity-25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** Fills the given area (default: most of a page) while its data loads. */
export function LoadingArea({
  label = 'Loading',
  className = 'min-h-[50vh]',
}: {
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex items-center justify-center text-accent', className)}>
      <Spinner className="size-6" label={label} />
    </div>
  );
}
