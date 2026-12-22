import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react';
import { ChevronDown, Eye, EyeOff } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useFieldControl } from './Field';

const control =
  'block w-full min-w-0 rounded-lg border border-line-control bg-surface text-ink placeholder:text-ink-muted ' +
  'hover:border-ink-muted focus-visible:border-accent focus-visible:outline-2 focus-visible:-outline-offset-1 ' +
  'focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-line-strong disabled:bg-subtle ' +
  'disabled:text-ink-muted aria-invalid:border-danger aria-invalid:focus-visible:outline-danger';

// Not in `control`: browsers match :read-only on every <select>.
const readOnly = 'read-only:bg-subtle';

export type ControlSize = 'sm' | 'md' | 'lg';
const heights: Record<ControlSize, string> = {
  sm: 'h-8 px-2.5 text-[13px]',
  md: 'h-9 px-3 text-sm',
  lg: 'h-11 px-3.5 text-base',
};

export interface InputProps extends Omit<ComponentPropsWithRef<'input'>, 'size'> {
  size?: ControlSize;
  /** Short text inside the box, before the value (one or two characters). Decorative, like `suffix`. */
  prefix?: string;
  /** e.g. "minutes" or "%". Decorative: say the unit in the label or hint as well. */
  suffix?: string;
}

export function Input({ size = 'md', prefix, suffix, className, ...props }: InputProps) {
  const field = useFieldControl(props);
  const input = (
    <input
      {...props}
      {...field}
      className={cn(
        control,
        heights[size],
        prefix && 'pl-8',
        suffix && 'pr-16',
        !prefix && !suffix && className,
      )}
    />
  );
  if (!prefix && !suffix) return input;
  return (
    <div className={cn('relative', className)}>
      {prefix && <Affix side="left">{prefix}</Affix>}
      {input}
      {suffix && <Affix side="right">{suffix}</Affix>}
    </div>
  );
}

function Affix({ side, children }: { side: 'left' | 'right'; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-y-0 flex items-center text-[13px] text-ink-muted',
        side === 'left' ? 'left-3' : 'right-3',
      )}
    >
      {children}
    </span>
  );
}

/** A password box with a button to show what was typed. Set `autoComplete` to help password managers. */
export function PasswordInput({
  size = 'md',
  className,
  ...props
}: Omit<InputProps, 'type' | 'prefix' | 'suffix'>) {
  const field = useFieldControl(props);
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className={cn('relative', className)}>
      <input
        {...props}
        {...field}
        type={visible ? 'text' : 'password'}
        spellCheck={false}
        autoCapitalize="off"
        className={cn(control, readOnly, heights[size], 'pr-10')}
      />
      <button
        type="button"
        aria-label={visible ? 'Hide password' : 'Show password'}
        onClick={() => setVisible((v) => !v)}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-ink-muted hover:text-ink"
      >
        <Icon aria-hidden className="size-4" />
      </button>
    </div>
  );
}

export interface TextareaProps extends ComponentPropsWithRef<'textarea'> {
  /** Grows with its content from `rows` up to `maxRows`, then scrolls. */
  autoGrow?: boolean;
  maxRows?: number;
  /** Monospace text for code, stdin and expected output. */
  mono?: boolean;
}

export function Textarea({
  autoGrow = false,
  maxRows = 20,
  mono,
  rows = 4,
  className,
  ref,
  ...props
}: TextareaProps) {
  const field = useFieldControl(props);
  const element = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => element.current!, []);

  const resize = () => {
    const el = element.current;
    if (!el || !autoGrow) return;
    const style = getComputedStyle(el);
    const lineHeight = parseFloat(style.lineHeight) || 20;
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) || 0;
    const borders = el.offsetHeight - el.clientHeight;
    el.style.height = 'auto';
    const max = lineHeight * maxRows + padding;
    el.style.height = `${Math.min(el.scrollHeight, max) + borders}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  };
  // After every render, so a value set by the parent resizes it as well as typing does.
  useLayoutEffect(resize);

  return (
    <textarea
      {...props}
      {...field}
      ref={element}
      rows={rows}
      onInput={(event) => {
        props.onInput?.(event);
        resize();
      }}
      className={cn(
        control,
        readOnly,
        'px-3 py-2 leading-5',
        autoGrow ? 'resize-none' : 'resize-y',
        mono && 'font-mono text-[13px]',
        className,
      )}
    />
  );
}

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<V extends string = string> extends Omit<
  ComponentPropsWithRef<'select'>,
  'size' | 'value' | 'onChange' | 'multiple'
> {
  size?: ControlSize;
  options: readonly SelectOption<V>[];
  value: V;
  onValueChange: (value: V) => void;
}

/** The browser's own select: familiar, accessible and fine on every platform. */
export function Select<V extends string>({
  size = 'md',
  options,
  value,
  onValueChange,
  className,
  ...props
}: SelectProps<V>) {
  const field = useFieldControl(props);
  return (
    <div className={cn('relative', className)}>
      <select
        {...props}
        {...field}
        value={value}
        onChange={(event) => onValueChange(event.target.value as V)}
        className={cn(control, heights[size], 'appearance-none truncate pr-9')}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-ink-muted"
      />
    </div>
  );
}
