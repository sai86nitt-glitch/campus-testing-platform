import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { cn } from '../../lib/cn';

type ToastTone = 'success' | 'error' | 'info';

export interface ToastOptions {
  /** Second line in regular weight. */
  description?: ReactNode;
  /** Milliseconds on screen; 0 keeps it until dismissed. Default 5 s, errors 10 s. */
  duration?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
  tone: ToastTone;
  message: ReactNode;
}

interface ToastApi {
  success: (message: ReactNode, options?: ToastOptions) => void;
  error: (message: ReactNode, options?: ToastOptions) => void;
  info: (message: ReactNode, options?: ToastOptions) => void;
}

const MAX_VISIBLE = 4;
const ToastContext = createContext<ToastApi | null>(null);

/** Mounted once in main.tsx (and in the test render helper). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const toast = useMemo<ToastApi>(() => {
    const add = (tone: ToastTone) => (message: ReactNode, options?: ToastOptions) => {
      const item: ToastItem = { ...options, id: nextId.current++, tone, message };
      setToasts((all) => [...all, item].slice(-MAX_VISIBLE));
    };
    return { success: add('success'), error: add('error'), info: add('info') };
  }, []);

  return (
    <ToastContext value={toast}>
      {children}
      {createPortal(
        // Always mounted: screen readers only announce additions to a live region they already know.
        <div
          data-toast-region=""
          role="region"
          aria-label="Notifications"
          className="pointer-events-none fixed right-4 bottom-4 z-60 w-96 max-w-[calc(100vw-2rem)]"
        >
          <div aria-live="polite" aria-relevant="additions" className="flex flex-col gap-2">
            {toasts.map((item) => (
              <Toast key={item.id} item={item} onDismiss={dismiss} />
            ))}
          </div>
        </div>,
        document.body,
      )}
    </ToastContext>
  );
}

const icons = { success: CircleCheck, error: CircleAlert, info: Info };
const iconColors: Record<ToastTone, string> = {
  success: 'text-success-ink',
  error: 'text-danger-ink',
  info: 'text-ink-secondary',
};

function Toast({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const { id, tone, message, description, duration = tone === 'error' ? 10_000 : 5_000 } = item;
  const [paused, setPaused] = useState(false);
  const Icon = icons[tone];

  useEffect(() => {
    if (paused || duration === 0) return;
    const timer = setTimeout(() => onDismiss(id), duration);
    return () => clearTimeout(timer);
  }, [paused, duration, id, onDismiss]);

  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="pointer-events-auto flex animate-fade-in items-start gap-3 rounded-lg border border-line-strong bg-surface py-3 pr-2 pl-3.5 shadow-popover"
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', iconColors[tone])} />
      <div className="min-w-0 flex-1 break-words">
        <div className="font-medium">{message}</div>
        {description && <div className="mt-0.5 text-ink-secondary">{description}</div>}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(id)}
        className="-my-1 flex size-7 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-subtle hover:text-ink"
      >
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}

/** Brief confirmation of something that just happened. Errors about a form belong in the form instead. */
export function useToast(): ToastApi {
  const toast = useContext(ToastContext);
  if (!toast) throw new Error('useToast() needs a ToastProvider');
  return toast;
}
