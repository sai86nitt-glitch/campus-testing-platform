import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';
import { IconButton } from './Button';
import { pushModal, tabbableElements } from './modalStack';

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';

const widths: Record<DialogSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-3xl',
  xl: 'max-w-6xl',
};

export interface DialogProps {
  open: boolean;
  /** Called for Esc and the close button. Keep the dialog open by not changing `open`. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons, right-aligned: secondary first, primary last. */
  footer?: ReactNode;
  /** Makes the dialog a form, so a `type="submit"` button in the footer (and Enter) submits it. */
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  size?: DialogSize;
  /** False removes the close button and ignores Esc, for steps that must be answered. */
  dismissible?: boolean;
  /** Off by default: a stray click must not throw away a half-filled form. */
  closeOnOverlayClick?: boolean;
  /** Default: an element with `data-autofocus`, else the first control in the body, else in the footer. */
  initialFocus?: RefObject<HTMLElement | null>;
  role?: 'dialog' | 'alertdialog';
}

/**
 * A modal window. Focus moves in, stays in, and returns to where it was; the page behind is inert and does
 * not scroll. The content is unmounted while closed, so its state starts fresh every time.
 */
export function Dialog(props: DialogProps) {
  return props.open ? createPortal(<DialogWindow {...props} />, document.body) : null;
}

function DialogWindow({
  onClose,
  title,
  description,
  children,
  footer,
  onSubmit,
  size = 'md',
  dismissible = true,
  closeOnOverlayClick = false,
  initialFocus,
  role = 'dialog',
}: DialogProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const pressedOverlay = useRef(false);

  const escape = useRef(onClose);
  useEffect(() => {
    escape.current = onClose;
  });

  useLayoutEffect(() => {
    // Before pushModal: making the page inert blurs whatever is focused there.
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const rootElement = root.current!;
    const remove = pushModal({ root: rootElement, onEscape: dismissible ? () => escape.current() : null });
    if (!rootElement.contains(document.activeElement)) {
      const target =
        initialFocus?.current ??
        rootElement.querySelector<HTMLElement>('[data-autofocus]') ??
        (body.current && tabbableElements(body.current)[0]) ??
        tabbableElements(rootElement).find((el) => !el.hasAttribute('data-dialog-close')) ??
        panel.current;
      target?.focus();
    }
    return () => {
      remove();
      if (previous?.isConnected) previous.focus();
    };
    // Opening and closing only: re-running on a new ref object would steal focus while typing.
  }, [dismissible]);

  const content = (
    <>
      <div className="flex items-start gap-4 px-6 pt-5">
        <div className="min-w-0 flex-1">
          <h2 id={`${id}-title`} className="text-base font-semibold break-words">
            {title}
          </h2>
          {description && (
            <div id={`${id}-description`} className="mt-1 text-ink-secondary">
              {description}
            </div>
          )}
        </div>
        {dismissible && (
          <IconButton
            label="Close"
            icon={X}
            size="sm"
            data-dialog-close=""
            onClick={onClose}
            className="-mt-1 -mr-2"
          />
        )}
      </div>
      <div ref={body} className={cn('min-h-0 flex-1 overflow-y-auto px-6', children ? 'py-5' : 'pt-5')}>
        {children}
      </div>
      {footer && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-6 py-4">
          {footer}
        </div>
      )}
    </>
  );

  return (
    <div
      ref={root}
      data-floating-root=""
      className="fixed inset-0 z-40 flex animate-fade-in items-center justify-center bg-ink/40 p-4"
      onPointerDown={(event) => {
        pressedOverlay.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // Only a click that also started on the overlay: selecting text may end there.
        if (
          closeOnOverlayClick &&
          dismissible &&
          pressedOverlay.current &&
          event.target === event.currentTarget
        ) {
          onClose();
        }
      }}
    >
      <div
        ref={panel}
        role={role}
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={description ? `${id}-description` : undefined}
        tabIndex={-1}
        className={cn(
          'flex max-h-full w-full flex-col rounded-xl border border-line bg-surface shadow-dialog outline-none',
          widths[size],
        )}
      >
        {onSubmit ? (
          <form
            noValidate
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              // React events bubble through portals: do not submit a form this dialog was opened from.
              event.stopPropagation();
              onSubmit(event);
            }}
          >
            {content}
          </form>
        ) : (
          content
        )}
      </div>
    </div>
  );
}
