import { useEffect, useId, useRef, type ComponentPropsWithRef, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { FieldError } from './Field';

const box = 'size-4 shrink-0 accent-accent disabled:cursor-not-allowed';

export interface CheckboxProps extends Omit<ComponentPropsWithRef<'input'>, 'type' | 'onChange' | 'checked'> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Leave out only with `aria-label` (row selection in a table). */
  label?: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  /** Some but not all of the group is selected ("select all" boxes). */
  indeterminate?: boolean;
}

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  hint,
  error,
  indeterminate = false,
  className,
  disabled,
  ...props
}: CheckboxProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Only reachable from script; there is no HTML attribute for it.
    if (input.current) input.current.indeterminate = indeterminate;
  }, [indeterminate, checked]);

  const control = (
    <input
      ref={input}
      {...props}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={(event) => onCheckedChange(event.target.checked)}
      aria-invalid={error ? true : undefined}
      aria-describedby={cn(error && `${id}-error`, hint && `${id}-hint`) || undefined}
      className={cn(box, label ? 'mt-0.5' : className)}
    />
  );
  if (!label) return control;
  return (
    <div className={className}>
      <label className={cn('flex w-fit items-start gap-2.5', disabled ? 'text-ink-muted' : 'cursor-pointer')}>
        {control}
        <span className="min-w-0">{label}</span>
      </label>
      {hint && (
        <p id={`${id}-hint`} className="mt-0.5 ml-6.5 text-[13px] text-ink-muted">
          {hint}
        </p>
      )}
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}

/** An on/off setting, laid out as a row: text on the left, switch on the right. */
export function Switch({ checked, onCheckedChange, label, hint, disabled, className }: SwitchProps) {
  const id = useId();
  return (
    <div className={cn('flex items-start justify-between gap-6', className)}>
      <div className="min-w-0">
        <label
          htmlFor={id}
          id={`${id}-label`}
          className={cn('font-medium', disabled ? 'text-ink-muted' : 'cursor-pointer')}
        >
          {label}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="mt-0.5 text-[13px] text-ink-muted">
            {hint}
          </p>
        )}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-50',
          checked ? 'bg-accent' : 'bg-line-control',
        )}
      >
        <span
          className={cn(
            'size-4 rounded-full bg-white transition-transform',
            checked ? 'translate-x-4.5' : 'translate-x-0.5',
          )}
        />
      </button>
    </div>
  );
}

export interface RadioOption<V extends string = string> {
  value: V;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps<V extends string = string> {
  label: ReactNode;
  hideLabel?: boolean;
  options: readonly RadioOption<V>[];
  value: V | null;
  onValueChange: (value: V) => void;
  error?: string | null;
  disabled?: boolean;
  /** `cards` puts a selectable border around each option; use it when options have hints. */
  variant?: 'plain' | 'cards';
  /** `horizontal` for two or three short labels. */
  orientation?: 'vertical' | 'horizontal';
  className?: string;
}

export function RadioGroup<V extends string>({
  label,
  hideLabel,
  options,
  value,
  onValueChange,
  error,
  disabled,
  variant = 'plain',
  orientation = 'vertical',
  className,
}: RadioGroupProps<V>) {
  const id = useId();
  return (
    <div
      role="radiogroup"
      aria-labelledby={`${id}-label`}
      aria-describedby={error ? `${id}-error` : undefined}
      aria-invalid={error ? true : undefined}
      className={cn('min-w-0', className)}
    >
      <div id={`${id}-label`} className={hideLabel ? 'sr-only' : 'mb-1.5 font-medium'}>
        {label}
      </div>
      <div
        className={cn(
          'flex',
          orientation === 'vertical' ? 'flex-col' : 'flex-wrap',
          variant === 'cards' ? 'gap-2' : orientation === 'vertical' ? 'gap-2.5' : 'gap-x-6 gap-y-2',
        )}
      >
        {options.map((option, index) => {
          const isDisabled = disabled || option.disabled;
          const hintId = `${id}-${index}-hint`;
          return (
            <label
              key={option.value}
              className={cn(
                'flex items-start gap-2.5',
                isDisabled ? 'text-ink-muted' : 'cursor-pointer',
                variant === 'cards' && 'rounded-lg border px-3.5 py-3',
                variant === 'cards' && orientation === 'horizontal' && 'min-w-48 flex-1',
                variant === 'cards' &&
                  (option.value === value
                    ? 'border-accent bg-accent-soft'
                    : 'border-line-control bg-surface hover:border-ink-muted'),
              )}
            >
              <input
                type="radio"
                name={id}
                value={option.value}
                checked={option.value === value}
                disabled={isDisabled}
                onChange={() => onValueChange(option.value)}
                aria-labelledby={`${id}-${index}`}
                aria-describedby={option.hint ? hintId : undefined}
                className={cn(box, 'mt-0.5')}
              />
              <span className="min-w-0">
                <span id={`${id}-${index}`} className={cn(option.hint && 'font-medium')}>
                  {option.label}
                </span>
                {option.hint && (
                  <span id={hintId} className="mt-0.5 block text-[13px] text-ink-secondary">
                    {option.hint}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}
