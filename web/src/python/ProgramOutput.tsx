import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { formatNumber } from '../lib/format';
import type { OutputSegment } from './usePythonRunner';

/**
 * How much of a long output is put on the page. A program may print 1 MiB, which takes the browser seconds to
 * lay out. The start shows what went wrong first, the end shows the traceback.
 */
const HEAD_CHARS = 40_000;
const TAIL_CHARS = 10_000;

export interface ProgramOutputProps {
  output: readonly OutputSegment[];
  /** Accessible name. */
  label?: string;
  /** Shown while there is no output. */
  empty?: ReactNode;
  /** Keep the newest line in view, unless the reader has scrolled up. For a program that is running. */
  follow?: boolean;
  /** Placement and height, e.g. "h-64" or "max-h-80". The content scrolls. */
  className?: string;
}

/** What a program printed, stdout and stderr in the order they were written. */
export function ProgramOutput({
  output,
  label = 'Program output',
  empty,
  follow,
  className,
}: ProgramOutputProps) {
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (output.length === 0) atEnd.current = true;
    if (follow && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [output, follow]);

  const { head, hidden, tail } = shorten(output);
  return (
    <div
      ref={box}
      role="region"
      aria-label={label}
      tabIndex={0}
      onScroll={(event) => {
        const el = event.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className={cn('overflow-auto focus-visible:-outline-offset-2', className)}
    >
      {output.length === 0 ? (
        empty
      ) : (
        <pre className="w-max min-w-full px-5 py-3 font-mono text-[13px] leading-5 [font-variant-ligatures:none]">
          <Segments segments={head} />
          {hidden > 0 && (
            <span className="my-2 block w-fit rounded-md bg-subtle px-2 py-1 font-sans text-ink-secondary">
              {formatNumber(hidden)} characters not shown here
            </span>
          )}
          <Segments segments={tail} />
        </pre>
      )}
    </div>
  );
}

const Segments = ({ segments }: { segments: readonly OutputSegment[] }) =>
  segments.map(({ stream, text }, i) => (
    <span key={i} className={stream === 'stderr' ? 'text-danger-ink' : undefined}>
      {text}
    </span>
  ));

function shorten(output: readonly OutputSegment[]) {
  const total = output.reduce((n, segment) => n + segment.text.length, 0);
  if (total <= HEAD_CHARS + TAIL_CHARS) return { head: output, hidden: 0, tail: [] };
  return {
    head: slice(output, 0, HEAD_CHARS),
    hidden: total - HEAD_CHARS - TAIL_CHARS,
    tail: slice(output, total - TAIL_CHARS, total),
  };
}

/** The characters from `from` up to `to`, counted across segments. */
function slice(output: readonly OutputSegment[], from: number, to: number): OutputSegment[] {
  const parts: OutputSegment[] = [];
  let offset = 0;
  for (const { stream, text } of output) {
    const part = text.slice(Math.max(0, from - offset), Math.max(0, to - offset));
    if (part) parts.push({ stream, text: part });
    offset += text.length;
  }
  return parts;
}
