import {
  cloneElement,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { LucideIcon } from 'lucide-react';
import { Link, type To } from 'react-router';
import { cn } from '../../lib/cn';
import { floatingRoot, useFloatingStyle } from './floating';

interface TriggerProps {
  id?: string;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  'aria-haspopup'?: 'menu';
  'aria-expanded'?: boolean;
  'aria-controls'?: string;
}

const MenuContext = createContext<(action?: () => void) => void>(() => undefined);

export interface DropdownMenuProps {
  /** One Button or IconButton. */
  trigger: ReactElement;
  /** MenuItem, MenuSeparator and MenuLabel elements. */
  children: ReactNode;
  align?: 'start' | 'end';
  className?: string;
}

/** A menu button. Arrow keys, Home, End and typing move between items; Esc, Tab and outside clicks close it. */
export function DropdownMenu({ trigger, children, align = 'start', className }: DropdownMenuProps) {
  const triggerElement = trigger as ReactElement<TriggerProps>;
  const id = useId();
  const triggerId = triggerElement.props.id ?? `${id}-trigger`;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [startAt, setStartAt] = useState<'first' | 'last'>('first');
  const menu = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const open = anchor !== null;
  const style = useFloatingStyle(open, anchor, menu, { side: 'bottom', align });

  const items = () => [
    ...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []),
  ];

  /**
   * Closed and refocused before the action runs, so a dialog opened by it sees the trigger as the element
   * to return focus to.
   */
  const close = (action?: () => void) => {
    flushSync(() => setAnchor(null));
    anchor?.focus();
    action?.();
  };

  useLayoutEffect(() => {
    if (open) (startAt === 'last' ? items().at(-1) : items()[0])?.focus();
  }, [open, startAt]);

  useEffect(() => {
    if (!anchor) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !anchor.contains(target)) setAnchor(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [anchor]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const all = items();
    const index = all.indexOf(document.activeElement as HTMLElement);
    const focusAt = (i: number) => all[(i + all.length) % all.length]?.focus();
    if (event.key === 'ArrowDown') focusAt(index + 1);
    else if (event.key === 'ArrowUp') focusAt(index < 0 ? -1 : index - 1);
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(-1);
    else if (event.key === 'Escape') close();
    else if (event.key === 'Tab') {
      // Back to the trigger without preventing Tab, so focus goes on from there.
      close();
      return;
    } else if (
      event.key.length === 1 &&
      event.key !== ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const recent = event.timeStamp - typed.current.at < 600;
      typed.current = {
        text: (recent ? typed.current.text : '') + event.key.toLowerCase(),
        at: event.timeStamp,
      };
      const order = [
        ...all.slice(index + (recent ? 0 : 1)),
        ...all.slice(0, Math.max(0, index + (recent ? 0 : 1))),
      ];
      order.find((el) => el.textContent?.trim().toLowerCase().startsWith(typed.current.text))?.focus();
    } else return;
    event.preventDefault();
    // The Esc that closes the menu must not also close the dialog around it.
    event.stopPropagation();
  };

  const toggle = (element: HTMLElement, at: 'first' | 'last' = 'first') => {
    setStartAt(at);
    setAnchor(open ? null : element);
  };

  return (
    <>
      {cloneElement(triggerElement, {
        id: triggerId,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-controls': open ? `${id}-menu` : undefined,
        onClick: (event) => {
          triggerElement.props.onClick?.(event);
          toggle(event.currentTarget);
        },
        onKeyDown: (event) => {
          triggerElement.props.onKeyDown?.(event);
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            toggle(event.currentTarget, event.key === 'ArrowUp' ? 'last' : 'first');
          }
        },
      })}
      {open &&
        createPortal(
          <MenuContext value={close}>
            <div
              ref={menu}
              id={`${id}-menu`}
              role="menu"
              aria-labelledby={triggerId}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
              // A click in the portal must not reach a clickable row the menu belongs to.
              onClick={(event) => event.stopPropagation()}
              style={style}
              className={cn(
                'z-50 max-h-[calc(100dvh-16px)] min-w-44 animate-fade-in overflow-y-auto rounded-lg border',
                'border-line bg-surface p-1 shadow-popover outline-none',
                className,
              )}
            >
              {children}
            </div>
          </MenuContext>,
          floatingRoot(anchor),
        )}
    </>
  );
}

interface MenuItemProps {
  children: ReactNode;
  icon?: LucideIcon;
  /** Second line: why the item is disabled, or what it does when the label is not enough. */
  hint?: ReactNode;
  onSelect?: () => void;
  /** Navigates inside the app instead of calling onSelect. */
  to?: To;
  /** A plain link (downloads). */
  href?: string;
  download?: boolean;
  tone?: 'default' | 'danger';
  disabled?: boolean;
}

export function MenuItem({
  children,
  icon: Icon,
  hint,
  onSelect,
  to,
  href,
  download,
  tone,
  disabled,
}: MenuItemProps) {
  const close = useContext(MenuContext);
  const danger = tone === 'danger';
  const props = {
    role: 'menuitem',
    tabIndex: -1,
    'aria-disabled': disabled || undefined,
    className: cn(
      'flex w-full items-start gap-2.5 rounded-md px-2.5 py-1.5 text-left outline-none',
      disabled
        ? 'cursor-not-allowed text-ink-muted'
        : danger
          ? 'text-danger-ink focus:bg-danger-soft'
          : 'text-ink focus:bg-subtle',
    ),
    // One highlight for mouse and keyboard: hovering moves focus.
    onPointerMove: (event: MouseEvent<HTMLElement>) => {
      if (!disabled && document.activeElement !== event.currentTarget) event.currentTarget.focus();
    },
  };
  const content = (
    <>
      {Icon && <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', !danger && 'text-ink-muted')} />}
      <span className="min-w-0">
        {children}
        {hint && <span className="block text-xs text-ink-muted">{hint}</span>}
      </span>
    </>
  );
  if (to !== undefined && !disabled) {
    return (
      <Link {...props} to={to} onClick={() => close(onSelect)}>
        {content}
      </Link>
    );
  }
  if (href !== undefined && !disabled) {
    return (
      <a {...props} href={href} download={download} onClick={() => close(onSelect)}>
        {content}
      </a>
    );
  }
  return (
    <button {...props} type="button" onClick={() => !disabled && close(onSelect)}>
      {content}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="-mx-1 my-1 h-px bg-line" />;
}

/** Non-interactive text at the top of a menu, such as the signed-in account. */
export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 py-1.5 text-[13px] text-ink-secondary">{children}</div>;
}
