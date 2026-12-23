import { cn } from '../../lib/cn';

export interface ProgressBarProps {
  /** Announced name, e.g. "Answers graded". */
  label: string;
  /** Leave out while the amount of work is unknown. */
  value?: number;
  max?: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger';
  /** `thin` for a bar at the edge of the screen or a panel. */
  size?: 'thin' | 'md';
  className?: string;
}

const fills = { accent: 'bg-accent', success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' };

export function ProgressBar({
  label,
  value,
  max = 100,
  tone = 'accent',
  size = 'md',
  className,
}: ProgressBarProps) {
  const known = value !== undefined;
  const clamped = known ? Math.min(max, Math.max(0, value)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={known ? clamped : undefined}
      className={cn(
        'w-full overflow-hidden bg-line',
        size === 'thin' ? 'h-0.5' : 'h-1.5 rounded-full',
        className,
      )}
    >
      <div
        className={cn(
          'h-full rounded-full',
          fills[tone],
          known ? 'transition-[width]' : 'w-1/4 animate-indeterminate',
        )}
        style={known ? { width: `${max > 0 ? (clamped / max) * 100 : 0}%` } : undefined}
      />
    </div>
  );
}
