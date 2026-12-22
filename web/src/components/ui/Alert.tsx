import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import { cn } from '../../lib/cn';

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

const looks: Record<AlertTone, { box: string; icon: string; Icon: typeof Info }> = {
  info: { box: 'border-line-strong bg-subtle', icon: 'text-ink-secondary', Icon: Info },
  success: { box: 'border-success-line bg-success-soft', icon: 'text-success-ink', Icon: CircleCheck },
  warning: { box: 'border-warning-line bg-warning-soft', icon: 'text-warning-ink', Icon: TriangleAlert },
  danger: { box: 'border-danger-line bg-danger-soft', icon: 'text-danger-ink', Icon: CircleAlert },
};

export interface AlertProps {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
  /** One small button, e.g. Retry. */
  action?: ReactNode;
  /** Default: `alert` (announced at once) for danger, none otherwise. */
  role?: 'alert' | 'status' | 'note';
  className?: string;
}

/** A message that stays in the page, next to what it is about. */
export function Alert({ tone = 'info', title, children, action, role, className }: AlertProps) {
  const { box, icon, Icon } = looks[tone];
  return (
    <div
      role={role ?? (tone === 'danger' ? 'alert' : undefined)}
      className={cn('flex items-start gap-3 rounded-lg border px-3.5 py-3', box, className)}
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', icon)} />
      <div className="min-w-0 flex-1 break-words">
        {title && <div className="font-medium">{title}</div>}
        {children && <div className={cn(title && 'mt-0.5 text-ink-secondary')}>{children}</div>}
      </div>
      {action && <div className="-my-1 shrink-0">{action}</div>}
    </div>
  );
}
