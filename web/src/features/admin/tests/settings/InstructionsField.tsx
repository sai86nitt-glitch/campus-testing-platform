import { LIMITS } from '../../../../../../shared/constants';
import { Markdown } from '../../../../components/Markdown';
import { Field, Tabs, Textarea } from '../../../../components/ui';
import { formatNumber } from '../../../../lib/format';

export function InstructionsField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  return (
    <div>
      <div className="mb-1 flex items-baseline gap-2">
        <h3 className="font-medium">Instructions</h3>
        <span className="text-xs text-ink-muted">Optional</span>
        <span className="ml-auto text-xs text-ink-muted tabular-nums">
          {formatNumber(value.length)} / {formatNumber(LIMITS.instructionsMaxChars)}
        </span>
      </div>
      <Tabs
        label="Instructions"
        tabs={[
          {
            value: 'write',
            label: 'Write',
            panel: (
              <Field
                label="Instructions"
                hideLabel
                hint="Candidates read this before they press Start. Formatting: **bold**, - for a list, ### for a heading, `code`."
                error={error}
              >
                <Textarea
                  name="instructions"
                  autoGrow
                  rows={8}
                  maxRows={20}
                  maxLength={LIMITS.instructionsMaxChars}
                  value={value}
                  onChange={(event) => onChange(event.target.value)}
                />
              </Field>
            ),
          },
          {
            value: 'preview',
            label: 'Preview',
            panel: (
              <div className="min-h-48 rounded-lg border border-line px-4 py-3 text-[15px]">
                {value.trim() ? (
                  <Markdown>{value}</Markdown>
                ) : (
                  <p className="text-sm text-ink-muted">There are no instructions yet.</p>
                )}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
