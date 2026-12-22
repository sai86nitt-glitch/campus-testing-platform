import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cn } from '../../../lib/cn';

interface SplitPaneProps {
  /** `columns`: side by side with a vertical divider. `rows`: stacked with a horizontal one. */
  direction: 'columns' | 'rows';
  /** Share of the first pane, in percent. */
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  /** What the divider resizes, for screen readers: "Resize the problem statement". */
  label: string;
  first: ReactNode;
  second: ReactNode;
  className?: string;
}

export const clampShare = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.round(value * 10) / 10));

const KEY_STEP = 4;

/**
 * Two panes with a divider that can be dragged or moved with the arrow keys (Home and End jump to the
 * limits). Controlled, so the size survives a change of question.
 */
export function SplitPane({
  direction,
  value,
  onChange,
  min = 25,
  max = 75,
  label,
  first,
  second,
  className,
}: SplitPaneProps) {
  const container = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const columns = direction === 'columns';
  const share = clampShare(value, min, max);

  const shareAt = (event: PointerEvent): number => {
    const box = container.current!.getBoundingClientRect();
    const ratio = columns ? (event.clientX - box.left) / box.width : (event.clientY - box.top) / box.height;
    return clampShare(ratio * 100, min, max);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const steps: Record<string, number> = columns
      ? { ArrowLeft: share - KEY_STEP, ArrowRight: share + KEY_STEP }
      : { ArrowUp: share - KEY_STEP, ArrowDown: share + KEY_STEP };
    const target = { ...steps, Home: min, End: max }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    onChange(clampShare(target, min, max));
  };

  return (
    <div
      ref={container}
      className={cn('flex min-h-0 min-w-0', columns ? 'flex-row' : 'flex-col', className)}
      // While dragging, the panes must not react: the editor would start selecting text under the pointer.
      style={dragging ? { userSelect: 'none', cursor: columns ? 'col-resize' : 'row-resize' } : undefined}
    >
      <div
        className={cn('flex min-h-0 min-w-0 flex-col', dragging && 'pointer-events-none')}
        style={{ flexBasis: `${share}%`, flexGrow: 0, flexShrink: 0 }}
      >
        {first}
      </div>
      <div
        role="separator"
        aria-orientation={columns ? 'vertical' : 'horizontal'}
        aria-label={label}
        aria-valuenow={Math.round(share)}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.focus();
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (dragging) onChange(shareAt(event));
        }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
        onLostPointerCapture={() => setDragging(false)}
        className={cn(
          'group relative z-10 flex shrink-0 touch-none items-center justify-center bg-line focus-visible:outline-offset-0',
          columns ? 'w-px cursor-col-resize' : 'h-px cursor-row-resize',
        )}
      >
        {/* A wider invisible grip around the 1 px line, and a handle that shows where to grab. */}
        <span className={cn('absolute', columns ? 'inset-y-0 -inset-x-1.5' : 'inset-x-0 -inset-y-1.5')} />
        <span
          aria-hidden
          className={cn(
            'absolute rounded-full border border-line-strong bg-surface transition-colors group-hover:border-accent group-hover:bg-accent-soft group-focus-visible:border-accent',
            dragging && 'border-accent bg-accent-soft',
            columns ? 'h-8 w-1.5' : 'h-1.5 w-8',
          )}
        />
      </div>
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', dragging && 'pointer-events-none')}>
        {second}
      </div>
    </div>
  );
}
