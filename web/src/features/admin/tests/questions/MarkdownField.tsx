import { useDeferredValue, useId, type ReactNode } from 'react';
import { Markdown } from '../../../../components/Markdown';
import { Field, Textarea } from '../../../../components/ui';
import { formatNumber } from '../../../../lib/format';

/** Characters left at which the counter appears; before that it is only noise. */
const COUNTER_FROM = 0.9;

export function lengthNote(text: string, max: number): string | undefined {
  return text.length >= max * COUNTER_FROM
    ? `${formatNumber(text.length)} / ${formatNumber(max)}`
    : undefined;
}

/** Long text with the formatted result next to it while typing. */
export function MarkdownField({
  label,
  value,
  onChange,
  max,
  error,
  hint,
  rows = 8,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  max: number;
  error?: string;
  hint?: ReactNode;
  rows?: number;
  autoFocus?: boolean;
}) {
  const hintId = useId();
  const shown = useDeferredValue(value);
  return (
    <div className="grid gap-x-5 gap-y-3 md:grid-cols-2">
      <Field label={label} error={error} aside={lengthNote(value, max)} required>
        <Textarea
          autoGrow
          rows={rows}
          maxRows={24}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={hint ? hintId : undefined}
          data-autofocus={autoFocus ? '' : undefined}
        />
      </Field>
      <section aria-label={`${label}: preview`} className="flex min-w-0 flex-col">
        <h4 className="mb-1.5 font-medium text-ink-secondary">Preview</h4>
        <div
          tabIndex={0}
          role="group"
          aria-label="Formatted text"
          className="max-h-[31rem] min-h-20 flex-1 overflow-y-auto rounded-lg border border-line bg-canvas px-4 py-3"
        >
          {shown.trim() ? (
            <Markdown>{shown}</Markdown>
          ) : (
            <p className="text-ink-muted">What candidates will read appears here as you type.</p>
          )}
        </div>
      </section>
      {/* Not the Field's own hint: below both columns, so that the text box and the preview line up. */}
      {hint && (
        <p id={hintId} className="-mt-1.5 text-[13px] text-ink-muted md:col-span-2">
          {hint}
        </p>
      )}
    </div>
  );
}

export const MARKDOWN_HINT = (
  <>
    Formatting: <code className="font-mono">**bold**</code>, <code className="font-mono">`code`</code>,{' '}
    <code className="font-mono">- list</code>, and <code className="font-mono">```</code> on a line of its own
    before and after a code block. Images are not supported.
  </>
);
