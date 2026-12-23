/** Building blocks of a reviewed question, shared by the candidate report and the grading queue. */
import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { countWords } from '../../../../../shared/scoring';
import { cn } from '../../../lib/cn';
import { formatDuration, formatNumber, plural } from '../../../lib/format';

/** Longer texts would make the page crawl; the Excel report and the test itself have the rest. */
const MAX_SHOWN_CHARS = 20_000;

/** A written answer exactly as typed. Not Markdown: a candidate's asterisks are asterisks. */
export function WrittenText({
  text,
  maxWords,
  timeSpentMs,
}: {
  text: string;
  maxWords: number | null;
  timeSpentMs?: number;
}) {
  const words = countWords(text);
  const over = maxWords !== null && words > maxWords;
  return (
    <>
      <p className="max-w-[75ch] text-[15px] leading-6 break-words whitespace-pre-wrap">{text}</p>
      <p className="mt-3 text-[13px] text-ink-muted">
        {plural(words, 'word')}
        {maxWords !== null && (
          <span className={cn(over && 'font-medium text-warning-ink')}>
            {over
              ? `, ${formatNumber(words - maxWords)} over the limit of ${formatNumber(maxWords)}`
              : ` of at most ${formatNumber(maxWords)}`}
          </span>
        )}
        {timeSpentMs !== undefined && ` · ${formatDuration(timeSpentMs)} on this question`}
      </p>
    </>
  );
}

export function ModelAnswer({ text }: { text: string }) {
  return (
    <div className="rounded-lg bg-subtle px-4 py-3">
      <h4 className="mb-1 text-[13px] font-medium text-ink-secondary">Model answer</h4>
      {text.trim() ? (
        <p className="max-w-[75ch] break-words whitespace-pre-wrap">{text}</p>
      ) : (
        <p className="text-ink-muted">This question has no model answer.</p>
      )}
    </div>
  );
}

/** Shows its content on request. The content is only built when it is open. */
export function Disclosure({ label, children }: { label: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
        className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 font-medium text-accent-strong hover:underline"
      >
        <ChevronRight aria-hidden className={cn('size-4 transition-transform', open && 'rotate-90')} />
        {label}
      </button>
      {open && (
        <div id={id} className="mt-2">
          {children}
        </div>
      )}
    </div>
  );
}

/** Program input or output. Says so when there is none, because an empty box looks like a fault. */
export function OutputBlock({
  label,
  text,
  empty = 'Nothing',
  note,
}: {
  label: string;
  text: string;
  empty?: string;
  note?: string;
}) {
  const cut = text.length > MAX_SHOWN_CHARS;
  return (
    <div className="min-w-0">
      <h5 className="mb-1 text-xs font-medium text-ink-secondary">{label}</h5>
      {text === '' ? (
        <p className="rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink-muted">{empty}</p>
      ) : (
        <pre
          tabIndex={0}
          aria-label={label}
          className="max-h-60 overflow-auto rounded-lg bg-subtle px-3 py-2 font-mono text-[13px] leading-5"
        >
          {cut ? text.slice(0, MAX_SHOWN_CHARS) : text}
        </pre>
      )}
      {(cut || note) && (
        <p className="mt-1 text-xs text-ink-muted">
          {cut ? `Only the first ${formatNumber(MAX_SHOWN_CHARS)} characters are shown.` : note}
        </p>
      )}
    </div>
  );
}
