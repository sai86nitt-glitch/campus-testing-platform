import { useId, useState, type DragEvent, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { LIMITS } from '../../../../shared/constants';
import { cn } from '../../lib/cn';
import { formatBytes } from '../../lib/format';
import { FieldError } from './Field';
import { Spinner } from './Spinner';

export interface FileDropzoneProps {
  /** e.g. "Choose an Excel file or drop it here". */
  label: string;
  hint?: ReactNode;
  /** File extensions with the dot, e.g. ['.xlsx', '.csv']. */
  accept: string[];
  maxBytes?: number;
  onFile: (file: File) => void;
  /** Shows a spinner with `busyLabel` and takes no files. */
  busy?: boolean;
  busyLabel?: string;
  /** An error from the upload. Wrong type and size are checked and shown by the component. */
  error?: string | null;
  disabled?: boolean;
  className?: string;
}

/** Takes one file by click, keyboard or drag and drop. */
export function FileDropzone({
  label,
  hint,
  accept,
  maxBytes = LIMITS.uploadMaxBytes,
  onFile,
  busy = false,
  busyLabel = 'Reading the file…',
  error,
  disabled = false,
  className,
}: FileDropzoneProps) {
  const id = useId();
  const [over, setOver] = useState(false);
  const [rejected, setRejected] = useState<string | null>(null);
  const inactive = busy || disabled;
  const shownError = rejected ?? error;

  const take = (files: FileList | null) => {
    const file = files?.[0];
    if (!file || inactive) return;
    const problem = check(files, accept, maxBytes);
    setRejected(problem);
    if (!problem) onFile(file);
  };

  const onDrag = (event: DragEvent) => {
    // Without this the browser opens the dropped file in place of the app.
    event.preventDefault();
    event.dataTransfer.dropEffect = inactive ? 'none' : 'copy';
    setOver(!inactive);
  };

  return (
    <div className={className}>
      <label
        onDragEnter={onDrag}
        onDragOver={onDrag}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          take(event.dataTransfer.files);
        }}
        className={cn(
          'flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-6 py-8 text-center',
          'transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent',
          inactive ? 'cursor-not-allowed bg-subtle' : 'cursor-pointer bg-surface hover:border-accent',
          over ? 'border-accent bg-accent-soft' : 'border-line-control',
        )}
      >
        {busy ? (
          <Spinner className="mb-1 size-5 text-accent" />
        ) : (
          <Upload aria-hidden className="mb-1 size-5 text-ink-muted" />
        )}
        <span className="font-medium">{busy ? busyLabel : label}</span>
        <input
          type="file"
          accept={accept.join(',')}
          disabled={inactive}
          aria-invalid={shownError ? true : undefined}
          aria-describedby={cn(shownError && `${id}-error`, `${id}-hint`)}
          onChange={(event) => {
            take(event.target.files);
            // So choosing the same file again (after fixing it) fires another change event.
            event.target.value = '';
          }}
          className="sr-only"
        />
        <span id={`${id}-hint`} className="text-[13px] text-ink-muted">
          {hint ?? `${accept.join(' or ')}, up to ${formatBytes(maxBytes)}`}
        </span>
      </label>
      <div aria-live="polite">
        <FieldError id={`${id}-error`}>{shownError}</FieldError>
      </div>
    </div>
  );
}

function check(files: FileList, accept: string[], maxBytes: number): string | null {
  const file = files[0]!;
  if (files.length > 1) return 'Add one file at a time.';
  if (!accept.some((ext) => file.name.toLowerCase().endsWith(ext.toLowerCase()))) {
    return `“${file.name}” is not a supported file. Use ${accept.join(' or ')}.`;
  }
  if (file.size === 0) return `“${file.name}” is empty.`;
  if (file.size > maxBytes) {
    return `“${file.name}” is ${formatBytes(file.size)}. The limit is ${formatBytes(maxBytes)}.`;
  }
  return null;
}
