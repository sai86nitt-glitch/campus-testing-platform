import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { floatingRoot, useFloatingStyle, type Side } from './floating';

interface TriggerProps {
  onPointerEnter?: (e: PointerEvent<Element>) => void;
  onPointerLeave?: (e: PointerEvent<Element>) => void;
  onFocus?: (e: FocusEvent<Element>) => void;
  onBlur?: (e: FocusEvent<Element>) => void;
  onClick?: (e: MouseEvent<Element>) => void;
  'aria-describedby'?: string;
}

export interface TooltipProps {
  content: ReactNode;
  /** One focusable element (Button, link, …) that passes unknown props on to its DOM node. */
  children: ReactElement;
  side?: Side;
  /** False when the tooltip only repeats the trigger's accessible name. */
  describe?: boolean;
}

/** Shown on hover (after a short delay) and on keyboard focus. Esc hides it. Never put essential text here. */
export function Tooltip({ content, children, side = 'top', describe = true }: TooltipProps) {
  const trigger = children as ReactElement<TriggerProps>;
  const id = useId();
  const [anchor, setAnchor] = useState<Element | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const open = anchor !== null;
  const style = useFloatingStyle(open, anchor, box, { side, align: 'center', gap: 6 });

  const show = (element: Element, delay: number) => {
    clearTimeout(timer.current);
    if (delay === 0) setAnchor(element);
    else timer.current = setTimeout(() => setAnchor(element), delay);
  };
  const hide = () => {
    clearTimeout(timer.current);
    setAnchor(null);
  };

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAnchor(null);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  if (content == null || content === '') return children;

  const props = trigger.props;
  return (
    <>
      {cloneElement(trigger, {
        onPointerEnter: (e) => {
          props.onPointerEnter?.(e);
          if (e.pointerType !== 'touch') show(e.currentTarget, 400);
        },
        onPointerLeave: (e) => {
          props.onPointerLeave?.(e);
          hide();
        },
        onFocus: (e) => {
          props.onFocus?.(e);
          // Not after a mouse click, and not when a closing menu hands focus back to a clicked button.
          if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, 0);
        },
        onBlur: (e) => {
          props.onBlur?.(e);
          hide();
        },
        onClick: (e) => {
          hide();
          props.onClick?.(e);
        },
        'aria-describedby': describe && open ? id : props['aria-describedby'],
      })}
      {open &&
        createPortal(
          <div
            ref={box}
            id={id}
            role="tooltip"
            aria-hidden={describe ? undefined : true}
            style={style}
            className="pointer-events-none z-50 max-w-xs animate-fade-in rounded-md bg-ink px-2 py-1 text-xs text-white"
          >
            {content}
          </div>,
          floatingRoot(anchor),
        )}
    </>
  );
}
