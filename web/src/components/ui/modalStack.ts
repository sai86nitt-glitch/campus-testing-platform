/**
 * Keyboard handling, focus containment and background blocking shared by all open dialogs. Only the
 * topmost one reacts; opening a confirmation from inside a dialog simply puts it on top.
 */
interface ModalEntry {
  root: HTMLElement;
  /** Null when Esc must not close it. */
  onEscape: (() => void) | null;
}

const stack: ModalEntry[] = [];
const MARK = 'data-inert-by-dialog';

const TABBABLE =
  'a[href], area[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), ' +
  'textarea:not(:disabled), summary, iframe, audio[controls], video[controls], [contenteditable="true"], [tabindex]';

export function tabbableElements(root: HTMLElement): HTMLElement[] {
  const elements = [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) =>
      el.tabIndex >= 0 && !el.closest('[inert], [hidden]') && getComputedStyle(el).visibility !== 'hidden',
  );
  // Tab stops at one radio per group: the checked one, or the first when none is.
  return elements.filter((el) => {
    if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true;
    const group = elements.filter(
      (o): o is HTMLInputElement => o instanceof HTMLInputElement && o.name === el.name,
    );
    return el === (group.find((o) => o.checked) ?? group[0]);
  });
}

/** Registers an open dialog; returns the function that removes it. */
export function pushModal(entry: ModalEntry): () => void {
  if (stack.length === 0) {
    document.addEventListener('keydown', onKeyDown);
    // Hiding the scrollbar widens the page; the padding keeps everything where it was.
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`;
    document.documentElement.style.overflow = 'hidden';
  }
  stack.push(entry);
  updateInert();
  return () => {
    stack.splice(stack.indexOf(entry), 1);
    updateInert();
    if (stack.length === 0) {
      document.removeEventListener('keydown', onKeyDown);
      document.documentElement.style.overflow = '';
      document.body.style.paddingRight = '';
    }
  };
}

/** Everything but the top dialog and the toasts is unreachable by mouse, keyboard and screen reader. */
function updateInert(): void {
  const top = stack.at(-1)?.root;
  for (const child of document.body.children) {
    const block = top !== undefined && !child.contains(top) && !child.hasAttribute('data-toast-region');
    if (block && !child.hasAttribute('inert')) {
      child.setAttribute('inert', '');
      child.setAttribute(MARK, '');
    } else if (!block && child.hasAttribute(MARK)) {
      child.removeAttribute('inert');
      child.removeAttribute(MARK);
    }
  }
}

function onKeyDown(event: KeyboardEvent): void {
  const top = stack.at(-1);
  // Menus stop propagation of the Esc that closes them, and components that used the key prevent it.
  if (!top || event.defaultPrevented || event.isComposing) return;
  if (event.key === 'Escape' && top.onEscape) {
    event.preventDefault();
    top.onEscape();
  } else if (event.key === 'Tab') {
    trapTab(event, top.root);
  }
}

function trapTab(event: KeyboardEvent, root: HTMLElement): void {
  const items = tabbableElements(root);
  const first = items[0];
  const last = items.at(-1);
  if (!first || !last) {
    event.preventDefault();
    return;
  }
  const active = document.activeElement;
  // A focused toast button is outside; the next Tab returns to the dialog.
  const outside = !root.contains(active);
  if (
    event.shiftKey &&
    (outside || active === first || (!items.includes(active as HTMLElement) && isBefore(active, first)))
  ) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (outside || active === last)) {
    event.preventDefault();
    first.focus();
  }
}

/** True when nothing tabbable precedes `active` (focus is on the dialog panel itself, say). */
function isBefore(active: Element | null, first: Element): boolean {
  return Boolean(active && active.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING);
}
