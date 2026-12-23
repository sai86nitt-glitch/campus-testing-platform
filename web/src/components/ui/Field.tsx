import { createContext, useContext, useId, type ReactNode } from 'react';
import { CircleAlert } from 'lucide-react';
import { cn } from '../../lib/cn';

interface FieldContextValue {
  controlId: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export interface FieldControlProps {
  id?: string;
  required?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling';
  'aria-required'?: boolean | 'true' | 'false';
}

/**
 * The id and ARIA attributes a control inside a Field must carry. Input, Textarea and Select call this;
 * custom controls (the code editor, for one) should too. Explicit props win over the Field's.
 */
export function useFieldControl(own: FieldControlProps = {}): FieldControlProps {
  const field = useContext(FieldContext);
  if (!field) return {};
  return {
    id: own.id ?? field.controlId,
    'aria-describedby': cn(own['aria-describedby'], field.describedBy) || undefined,
    'aria-invalid': own['aria-invalid'] ?? (field.invalid || undefined),
    'aria-required': own['aria-required'] ?? (field.required || undefined),
  };
}

export interface FieldProps {
  label: ReactNode;
  /** Hides the label visually, e.g. for a search box. It is still announced. */
  hideLabel?: boolean;
  hint?: ReactNode;
  /** Replaces nothing: the hint stays visible, because it usually explains how to fix the error. */
  error?: string | null;
  /** Announced to assistive technology. Not marked visually: fields are required unless marked optional. */
  required?: boolean;
  /** Shows "Optional" next to the label. */
  optional?: boolean;
  /** Right-aligned on the label row, e.g. a character counter or a small link. */
  aside?: ReactNode;
  className?: string;
  /** Exactly one control. */
  children: ReactNode;
}

/** Label, hint and error for one control, connected with for/id, aria-describedby and aria-invalid. */
export function Field({
  label,
  hideLabel,
  hint,
  error,
  required,
  optional,
  aside,
  className,
  children,
}: FieldProps) {
  const id = useId();
  const controlId = `${id}-control`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const optionalId = `${id}-optional`;
  const describedBy = cn(error && errorId, hint && hintId, optional && optionalId) || undefined;

  return (
    <div className={cn('min-w-0', className)}>
      <div className={cn('mb-1.5 flex items-baseline gap-2', hideLabel && !aside && 'sr-only')}>
        <label htmlFor={controlId} className={cn('font-medium text-ink', hideLabel && 'sr-only')}>
          {label}
        </label>
        {optional && (
          <span id={optionalId} className="text-xs text-ink-muted">
            Optional
          </span>
        )}
        {aside && <div className="ml-auto text-xs text-ink-muted">{aside}</div>}
      </div>
      <FieldContext value={{ controlId, describedBy, invalid: Boolean(error), required: Boolean(required) }}>
        {children}
      </FieldContext>
      <FieldError id={errorId}>{error}</FieldError>
      {hint && (
        <p id={hintId} className="mt-1.5 text-[13px] text-ink-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="mt-1.5 flex items-start gap-1.5 text-[13px] text-danger-ink">
      <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
