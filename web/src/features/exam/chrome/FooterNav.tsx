import { ChevronLeft, ChevronRight, Eraser, Flag } from 'lucide-react';
import { Button, Tooltip } from '../../../components/ui';
import { cn } from '../../../lib/cn';

interface FooterNavProps {
  editable: boolean;
  flagged: boolean;
  canClear: boolean;
  isFirst: boolean;
  isLast: boolean;
  onToggleFlag: () => void;
  onClear: () => void;
  onPrevious: () => void;
  onNext: () => void;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const ALT = isMac ? 'Option' : 'Alt';

/** The actions for the question on screen. Always in the same place, whatever the question type. */
export function FooterNav({
  editable,
  flagged,
  canClear,
  isFirst,
  isLast,
  onToggleFlag,
  onClear,
  onPrevious,
  onNext,
}: FooterNavProps) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-t border-line bg-surface px-4">
      {/* Same width in both states, so the button next to it does not move when the label changes. */}
      <button
        type="button"
        aria-pressed={flagged}
        disabled={!editable}
        onClick={onToggleFlag}
        className={cn(
          'inline-flex h-9 w-48 shrink-0 items-center justify-center gap-2 rounded-lg border text-sm font-medium whitespace-nowrap transition-colors select-none disabled:cursor-not-allowed disabled:opacity-50',
          flagged
            ? 'border-warning-line bg-warning-soft text-warning-ink hover:border-warning'
            : 'border-line-strong bg-surface text-ink hover:bg-subtle',
        )}
      >
        <Flag aria-hidden className={cn('size-4 shrink-0', flagged && 'fill-warning')} />
        {flagged ? 'Marked for review' : 'Mark for review'}
      </button>
      <Button variant="ghost" icon={Eraser} disabled={!editable || !canClear} onClick={onClear}>
        Clear response
      </Button>

      <div className="ml-auto flex items-center gap-2">
        <Tooltip content={`Previous question (${ALT}+P)`}>
          <Button icon={ChevronLeft} disabled={isFirst} onClick={onPrevious}>
            Previous
          </Button>
        </Tooltip>
        <Tooltip content={`Next question (${ALT}+N)`}>
          <Button variant="primary" disabled={isLast} onClick={onNext}>
            Next
            <ChevronRight aria-hidden className="size-4 shrink-0" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
