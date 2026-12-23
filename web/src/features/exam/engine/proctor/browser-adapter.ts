/**
 * The real ProctorAdapter. This is the only file of the proctor that touches window, document, navigator and
 * screen; everything else goes through the object it returns.
 */
import { CLIPBOARD_MARKER_MIME } from './clipboard';
import type {
  AdapterEvent,
  ClipboardPayload,
  EditableTarget,
  EventTargetName,
  ExclusiveHandle,
  ProctorAdapter,
  ProctorChannel,
} from './types';

/** Set by the CodeMirror extension on the editor root: clipboard and drag events inside it are its own. */
export const SELF_MANAGED_ATTR = 'data-proctor-clipboard';

const TEXT_INPUT_TYPES = /^(text|search|url|tel|email|password|)$/;

function transferOf(event: AdapterEvent): DataTransfer | null {
  const source = event as unknown as {
    clipboardData?: DataTransfer | null;
    dataTransfer?: DataTransfer | null;
  };
  return source.clipboardData ?? source.dataTransfer ?? null;
}

function targetElement(event: AdapterEvent): Element | null {
  const target = (event as unknown as Event).target as (Node & { nodeType?: number }) | null;
  if (!target || typeof target !== 'object') return null;
  // A selection inside text reports the text node.
  if (target.nodeType === 1) return target as Element;
  return target.parentElement ?? null;
}

function editableElement(element: Element | null, win: Window): HTMLElement | null {
  if (!element) return null;
  const view = win as unknown as typeof globalThis;
  if (element instanceof view.HTMLTextAreaElement)
    return element.readOnly || element.disabled ? null : element;
  if (element instanceof view.HTMLInputElement) {
    if (element.readOnly || element.disabled) return null;
    return TEXT_INPUT_TYPES.test(element.type) ? element : null;
  }
  const editable = element.closest<HTMLElement>('[contenteditable]');
  return editable && editable.isContentEditable ? editable : null;
}

function makeEditable(element: HTMLElement, win: Window): EditableTarget {
  const doc = win.document;
  const field = 'selectionStart' in element ? (element as HTMLTextAreaElement | HTMLInputElement) : null;
  return {
    selectedText() {
      if (field) return field.value.substring(field.selectionStart ?? 0, field.selectionEnd ?? 0);
      return doc.getSelection()?.toString() ?? '';
    },
    replaceSelection(text) {
      // execCommand is deprecated but every desktop browser implements it, and it is the only way to keep
      // the native undo stack and fire the input events React listens to.
      if (doc.activeElement !== element) element.focus();
      let done = false;
      try {
        done = text === '' ? doc.execCommand('delete') : doc.execCommand('insertText', false, text);
      } catch {
        done = false;
      }
      if (done || !field) return;
      field.setRangeText(text, field.selectionStart ?? 0, field.selectionEnd ?? 0, 'end');
      field.dispatchEvent(
        new (win as unknown as typeof globalThis).InputEvent('input', {
          bubbles: true,
          inputType: text === '' ? 'deleteByCut' : 'insertFromPaste',
          data: text || null,
        }),
      );
    },
  };
}

function fallbackUuid(): string {
  const random = () => Math.random().toString(36).slice(2, 10);
  return `id-${Date.now().toString(36)}-${random()}${random()}`;
}

export function createBrowserAdapter(win: Window = window): ProctorAdapter {
  const doc = win.document;
  const targets: Record<EventTargetName, EventTarget | undefined> = {
    window: win,
    document: doc,
    screen: win.screen as unknown as EventTarget | undefined,
  };
  const browserFullscreen =
    typeof win.matchMedia === 'function' ? win.matchMedia('(display-mode: fullscreen)') : null;

  return {
    now: () => win.performance.now(),
    wallNow: () => Date.now(),
    uuid: () => (typeof win.crypto?.randomUUID === 'function' ? win.crypto.randomUUID() : fallbackUuid()),
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (handle) => win.clearTimeout(handle as number),
    setInterval: (fn, ms) => win.setInterval(fn, ms),
    clearInterval: (handle) => win.clearInterval(handle as number),

    on(target, type, handler, options) {
      const eventTarget = targets[target];
      // Screen is an EventTarget only where the Window Management API exists (Chromium 100+).
      if (!eventTarget || typeof eventTarget.addEventListener !== 'function') return () => undefined;
      const listener = handler as unknown as EventListener;
      const capture = options?.capture === true;
      eventTarget.addEventListener(type, listener, { capture });
      return () => eventTarget.removeEventListener(type, listener, { capture });
    },

    isHidden: () => doc.visibilityState === 'hidden',
    // Stays true while focus is inside a child frame, although window `blur` fires then.
    hasFocus: () => doc.hasFocus(),
    isFullscreen: () => doc.fullscreenElement != null,
    isBrowserFullscreen: () => browserFullscreen?.matches === true,
    // The root element, so that dialogs, toasts and menus rendered in <body> stay visible.
    requestFullscreen: () => doc.documentElement.requestFullscreen({ navigationUI: 'hide' }),
    exitFullscreen: () => (doc.fullscreenElement ? doc.exitFullscreen() : Promise.resolve()),
    lockKeys(codes) {
      const keyboard = (win.navigator as unknown as { keyboard?: { lock?(codes: string[]): Promise<void> } })
        .keyboard;
      return keyboard?.lock ? keyboard.lock(codes) : Promise.resolve();
    },
    unlockKeys() {
      (win.navigator as unknown as { keyboard?: { unlock?(): void } }).keyboard?.unlock?.();
    },
    screenIsExtended() {
      const screen = win.screen as unknown as { isExtended?: unknown } | undefined;
      return typeof screen?.isExtended === 'boolean' ? screen.isExtended : undefined;
    },
    isOnline: () => win.navigator.onLine !== false,
    isMac() {
      const uaData = (win.navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData;
      return /mac/i.test(uaData?.platform ?? win.navigator.platform ?? '');
    },
    navigationType() {
      const entry = win.performance.getEntriesByType?.('navigation')[0] as
        PerformanceNavigationTiming | undefined;
      return entry?.type;
    },

    isSelfManaged: (event) => targetElement(event)?.closest(`[${SELF_MANAGED_ATTR}="self"]`) != null,
    editable(event) {
      const element = editableElement(targetElement(event), win);
      return element ? makeEditable(element, win) : null;
    },
    selectionText: () => doc.getSelection()?.toString() ?? '',
    readTransfer(event): ClipboardPayload {
      const transfer = transferOf(event);
      if (!transfer) return { text: '', marker: null, types: [], files: 0 };
      const types = Array.from(transfer.types ?? []);
      const marker = types.includes(CLIPBOARD_MARKER_MIME) ? transfer.getData(CLIPBOARD_MARKER_MIME) : null;
      return {
        text: transfer.getData('text/plain') ?? '',
        marker,
        types,
        files: transfer.files?.length ?? 0,
      };
    },
    writeMarker(event, marker, notice) {
      const transfer = transferOf(event);
      if (!transfer) return;
      transfer.clearData();
      transfer.setData('text/plain', notice);
      try {
        transfer.setData(CLIPBOARD_MARKER_MIME, marker);
      } catch {
        // Custom formats are not supported here: the notice text alone identifies our own copy.
      }
    },

    acquireExclusive(name, wait): Promise<ExclusiveHandle | null> {
      const locks = win.navigator.locks;
      // No Web Locks: behave as the only tab.
      if (!locks) return Promise.resolve({ release: () => undefined });
      return new Promise((resolve, reject) => {
        locks
          .request(name, wait ? { mode: 'exclusive' } : { mode: 'exclusive', ifAvailable: true }, (lock) => {
            if (!lock) {
              resolve(null);
              return undefined;
            }
            // The lock is held while this promise is pending, and the browser releases it when the document
            // dies (tab closed, crashed, navigated away).
            return new Promise<void>((release) => resolve({ release }));
          })
          .catch(reject);
      });
    },
    openChannel(name): ProctorChannel | null {
      const Channel = (win as unknown as typeof globalThis).BroadcastChannel;
      if (typeof Channel !== 'function') return null;
      const channel = new Channel(name);
      return {
        post: (message) => channel.postMessage(message),
        onMessage: (listener) => {
          channel.onmessage = (event: MessageEvent) => listener(event.data);
        },
        close: () => channel.close(),
      };
    },
  };
}
