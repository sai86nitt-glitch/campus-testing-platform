import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';

export type Side = 'top' | 'bottom';
export type Align = 'start' | 'center' | 'end';

const EDGE = 8;

/**
 * Where menus and tooltips are rendered. Outside the page flow, so a table's scroll container cannot clip
 * them, but inside the open dialog when there is one: everything outside it is inert.
 */
export function floatingRoot(anchor: Element | null): Element {
  return anchor?.closest('[data-floating-root]') ?? document.body;
}

/** Fixed coordinates next to `anchor`, flipped and shifted to stay on screen. Follows scroll and resize. */
export function useFloatingStyle(
  open: boolean,
  anchor: Element | null,
  floating: RefObject<HTMLElement | null>,
  { side, align, gap = 4 }: { side: Side; align: Align; gap?: number },
): CSSProperties {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPosition(null);
      return;
    }
    const update = () => {
      const box = floating.current;
      if (!box) return;
      const a = anchor.getBoundingClientRect();
      const width = box.offsetWidth;
      const height = box.offsetHeight;
      const above = a.top - gap - height;
      const below = a.bottom + gap;
      const fitsBelow = below + height <= window.innerHeight - EDGE;
      const top =
        side === 'bottom' ? (fitsBelow || above < EDGE ? below : above) : above >= EDGE ? above : below;
      const left =
        align === 'start' ? a.left : align === 'end' ? a.right - width : a.left + a.width / 2 - width / 2;
      const next = {
        top: Math.round(top),
        left: Math.round(Math.max(EDGE, Math.min(left, document.documentElement.clientWidth - width - EDGE))),
      };
      setPosition((prev) => (prev && prev.top === next.top && prev.left === next.left ? prev : next));
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open, anchor, floating, side, align, gap]);

  // Measured off-screen for the first frame. Not `visibility: hidden`: hidden elements cannot take focus.
  return position ? { position: 'fixed', ...position } : { position: 'fixed', left: 0, top: -9999 };
}
