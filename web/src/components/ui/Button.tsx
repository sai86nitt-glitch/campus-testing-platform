import type { ComponentPropsWithRef, MouseEvent, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Link, type To } from 'react-router';
import { cn } from '../../lib/cn';
import { Spinner } from './Spinner';
import { Tooltip } from './Tooltip';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const base =
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border font-medium whitespace-nowrap ' +
  'transition-colors select-none disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed ' +
  'aria-disabled:opacity-80';

const variants: Record<ButtonVariant, string> = {
  primary: 'border-accent bg-accent text-white hover:border-accent-strong hover:bg-accent-strong',
  secondary: 'border-line-strong bg-surface text-ink hover:bg-subtle',
  ghost: 'border-transparent text-ink-secondary hover:bg-subtle hover:text-ink',
  danger: 'border-danger bg-danger text-white hover:border-danger-strong hover:bg-danger-strong',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 text-[13px]',
  md: 'h-9 px-3.5 text-sm',
  lg: 'h-11 px-5 text-base',
};
const iconSizes: Record<ButtonSize, string> = { sm: 'size-3.5', md: 'size-4', lg: 'size-5' };

interface Look {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  children?: ReactNode;
}

type AsButton = Look & {
  to?: undefined;
  href?: undefined;
  loading?: boolean;
} & ComponentPropsWithRef<'button'>;
type AsRoute = Look & { to: To; href?: undefined } & Omit<ComponentPropsWithRef<typeof Link>, 'to'>;
type AsAnchor = Look & { href: string; to?: undefined } & ComponentPropsWithRef<'a'>;

export type ButtonProps = AsButton | AsRoute | AsAnchor;

/**
 * A button, a router link (`to`) or a plain link (`href`, e.g. downloads) with the same look.
 * `type` defaults to "button"; write `type="submit"` in forms.
 */
export function Button(props: ButtonProps) {
  const { variant = 'secondary', size = 'md', icon: Icon, children, className, ...rest } = props;
  const classes = cn(base, variants[variant], sizes[size], className);
  const icon = Icon && <Icon aria-hidden className={cn(iconSizes[size], 'shrink-0')} />;

  if (rest.to !== undefined) {
    return (
      <Link {...(rest as Omit<AsRoute, keyof Look>)} className={classes}>
        {icon}
        {children}
      </Link>
    );
  }
  if (rest.href !== undefined) {
    return (
      <a {...(rest as Omit<AsAnchor, keyof Look>)} className={classes}>
        {icon}
        {children}
      </a>
    );
  }
  const { loading = false, type = 'button', onClick, ...button } = rest as Omit<AsButton, keyof Look>;
  return (
    <button {...button} {...busyProps(loading, onClick)} type={type} className={classes}>
      {loading ? <Spinner className={iconSizes[size]} /> : icon}
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'children' | 'aria-label'> {
  /** Accessible name; also shown as a tooltip. Name the object too: "Delete question 3". */
  label: string;
  icon: LucideIcon;
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
  /** Shorter text for the tooltip when `label` spells out more than a sighted user needs. */
  tooltip?: string;
}

export function IconButton({
  label,
  icon: Icon,
  variant = 'ghost',
  size = 'md',
  loading = false,
  tooltip = label,
  type = 'button',
  className,
  onClick,
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip content={tooltip} describe={false}>
      <button
        {...rest}
        {...busyProps(loading, onClick)}
        type={type}
        aria-label={label}
        className={cn(base, variants[variant], size === 'sm' ? 'size-8' : 'size-9', className)}
      >
        {loading ? <Spinner className="size-4" /> : <Icon aria-hidden className="size-4" />}
      </button>
    </Tooltip>
  );
}

/**
 * A busy button stays focusable: `disabled` would drop keyboard focus to the page. Preventing the click
 * also blocks submitting the form with Enter, because browsers click the submit button for that.
 */
function busyProps(loading: boolean, onClick: ComponentPropsWithRef<'button'>['onClick']) {
  if (!loading) return { onClick };
  return {
    'aria-busy': true,
    'aria-disabled': true,
    onClick: (event: MouseEvent) => event.preventDefault(),
  };
}
