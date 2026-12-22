import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { useDocumentTitle } from '../../lib/useDocumentTitle';

/** The whole page is one message: a link that does not work, a test that is closed, a server that is down. */
export function MessageScreen({
  icon: Icon,
  title,
  eyebrow,
  children,
  action,
  role,
}: {
  icon: LucideIcon;
  title: string;
  /** What the message is about, usually the test's title. */
  eyebrow?: string;
  children: ReactNode;
  action?: ReactNode;
  role?: 'alert';
}) {
  useDocumentTitle(title);
  return (
    <div role={role} className="mx-auto max-w-lg py-6 text-center sm:py-12">
      <Icon aria-hidden className="mx-auto mb-4 size-8 text-ink-muted" strokeWidth={1.75} />
      {eyebrow && <p className="mb-1 break-words text-ink-secondary">{eyebrow}</p>}
      <h1 className="text-xl font-semibold tracking-tight break-words">{title}</h1>
      <div className="mt-2 space-y-3 text-ink-secondary">{children}</div>
      {action && <div className="mt-6 flex flex-col items-center gap-2">{action}</div>}
    </div>
  );
}
