import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROCTORING_OFF } from '../testing/fakes';
import { SELF_MANAGED_ATTR, createBrowserAdapter } from './browser-adapter';
import { CLIPBOARD_MARKER_MIME, CLIPBOARD_NOTICE } from './clipboard';
import { createProctor } from './proctor';
import type { AdapterEvent } from './types';

/** jsdom has neither ClipboardEvent nor DataTransfer. */
class FakeTransfer {
  private data = new Map<string, string>();
  files: File[] = [];
  constructor(initial: Record<string, string> = {}) {
    for (const [type, value] of Object.entries(initial)) this.data.set(type, value);
  }
  get types(): string[] {
    return [...this.data.keys()];
  }
  getData(type: string): string {
    return this.data.get(type) ?? '';
  }
  setData(type: string, value: string): void {
    this.data.set(type, value);
  }
  clearData(): void {
    this.data.clear();
  }
}

function clipboardEvent(type: string, target: Element, transfer = new FakeTransfer()): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: transfer });
  target.dispatchEvent(event);
  return event;
}

function mount<T extends HTMLElement>(element: T): T {
  document.body.append(element);
  return element;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('createBrowserAdapter', () => {
  it('reads the state of the page', () => {
    const adapter = createBrowserAdapter();
    expect(adapter.isHidden()).toBe(false);
    expect(adapter.isFullscreen()).toBe(false);
    expect(adapter.isOnline()).toBe(true);
    // jsdom has no screen.isExtended: "cannot tell", not "single screen".
    expect(adapter.screenIsExtended()).toBeUndefined();
    Object.defineProperty(window.screen, 'isExtended', { value: true, configurable: true });
    expect(adapter.screenIsExtended()).toBe(true);
    Reflect.deleteProperty(window.screen, 'isExtended');
    expect(adapter.now()).toBeTypeOf('number');
    expect(Math.abs(adapter.wallNow() - Date.now())).toBeLessThan(1_000);
  });

  it('creates ids the server accepts (8 to 64 characters), with and without crypto.randomUUID', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createBrowserAdapter().uuid()));
    expect(ids.size).toBe(50);
    const without = createBrowserAdapter({
      document,
      screen: window.screen,
      performance: window.performance,
      navigator: window.navigator,
      crypto: {},
    } as unknown as Window);
    const fallback = new Set(Array.from({ length: 50 }, () => without.uuid()));
    expect(fallback.size).toBe(50);
    for (const id of [...ids, ...fallback]) {
      expect(id.length).toBeGreaterThanOrEqual(8);
      expect(id.length).toBeLessThanOrEqual(64);
    }
  });

  it('attaches listeners, in the capture phase when asked, and detaches them again', () => {
    const adapter = createBrowserAdapter();
    const order: string[] = [];
    const inner = mount(document.createElement('button'));
    inner.addEventListener('keydown', (event) => {
      order.push('page');
      event.stopPropagation();
    });
    const off = adapter.on('window', 'keydown', () => order.push('proctor'), { capture: true });
    inner.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    // Before the page's own handler, and although that handler stops the event.
    expect(order).toEqual(['proctor', 'page']);
    off();
    inner.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    expect(order).toEqual(['proctor', 'page', 'page']);
  });

  it('does nothing for a target the browser does not have', () => {
    const adapter = createBrowserAdapter({
      document,
      performance: window.performance,
      navigator: window.navigator,
      screen: undefined,
    } as unknown as Window);
    const handler = vi.fn();
    expect(() => adapter.on('screen', 'change', handler)()).not.toThrow();
  });

  it('finds the editable field of an event: textarea, text input, contenteditable, but nothing read-only', () => {
    const adapter = createBrowserAdapter();
    const seen: Array<boolean> = [];
    const off = adapter.on('document', 'paste', (event) => seen.push(adapter.editable(event) !== null), {
      capture: true,
    });
    const textarea = mount(document.createElement('textarea'));
    const input = mount(document.createElement('input'));
    const checkbox = mount(Object.assign(document.createElement('input'), { type: 'checkbox' }));
    const readOnly = mount(Object.assign(document.createElement('textarea'), { readOnly: true }));
    const paragraph = mount(document.createElement('p'));
    for (const element of [textarea, input, checkbox, readOnly, paragraph]) clipboardEvent('paste', element);
    off();
    expect(seen).toEqual([true, true, false, false, false]);
  });

  it('reads and replaces the selection of a field, and tells React about the change', () => {
    const adapter = createBrowserAdapter();
    const textarea = mount(document.createElement('textarea'));
    textarea.value = 'hello world';
    textarea.setSelectionRange(6, 11);
    const inputs: string[] = [];
    textarea.addEventListener('input', () => inputs.push(textarea.value));
    let event: AdapterEvent | undefined;
    const off = adapter.on('document', 'cut', (received) => {
      event = received;
    });
    clipboardEvent('cut', textarea);
    off();
    const field = adapter.editable(event!)!;
    expect(field.selectedText()).toBe('world');
    field.replaceSelection('there');
    expect(textarea.value).toBe('hello there');
    expect(textarea.selectionStart).toBe(11);
    expect(inputs).toEqual(['hello there']);
  });

  it('reads what a clipboard event carries and writes the notice with the marker', () => {
    const adapter = createBrowserAdapter();
    const textarea = mount(document.createElement('textarea'));
    const transfer = new FakeTransfer({ 'text/plain': 'from outside', 'text/html': '<b>from outside</b>' });
    const payloads: unknown[] = [];
    const off = adapter.on('document', 'paste', (event) => {
      payloads.push(adapter.readTransfer(event));
      adapter.writeMarker(event, 'ctp:marker-1', CLIPBOARD_NOTICE);
      payloads.push(adapter.readTransfer(event));
    });
    clipboardEvent('paste', textarea, transfer);
    off();
    expect(payloads).toEqual([
      { text: 'from outside', marker: null, types: ['text/plain', 'text/html'], files: 0 },
      {
        text: CLIPBOARD_NOTICE,
        marker: 'ctp:marker-1',
        types: ['text/plain', CLIPBOARD_MARKER_MIME],
        files: 0,
      },
    ]);
  });

  it('recognises events inside an element that handles its own clipboard', () => {
    const adapter = createBrowserAdapter();
    const editor = mount(document.createElement('div'));
    editor.setAttribute(SELF_MANAGED_ATTR, 'self');
    const line = editor.appendChild(document.createElement('span'));
    const text = line.appendChild(document.createTextNode('code'));
    const outside = mount(document.createElement('textarea'));
    const seen: boolean[] = [];
    const off = adapter.on('document', 'copy', (event) => seen.push(adapter.isSelfManaged(event)));
    clipboardEvent('copy', line);
    // A selection inside text reports the text node as the target.
    text.dispatchEvent(new Event('copy', { bubbles: true }));
    clipboardEvent('copy', outside);
    off();
    expect(seen).toEqual([true, true, false]);
  });

  it('behaves as the only tab where Web Locks do not exist', async () => {
    const adapter = createBrowserAdapter();
    expect('locks' in navigator).toBe(false);
    const handle = await adapter.acquireExclusive!('ctp-test', false);
    expect(handle).not.toBeNull();
    expect(() => handle!.release()).not.toThrow();
  });

  it('refuses fullscreen like the browser does when it is not available', async () => {
    const adapter = createBrowserAdapter();
    // jsdom has no requestFullscreen; a browser rejects without a user gesture. Both must reject, not throw
    // synchronously out of a click handler.
    await expect((async () => adapter.requestFullscreen())()).rejects.toBeInstanceOf(Error);
    await expect(adapter.exitFullscreen()).resolves.toBeUndefined();
  });
});

describe('the proctor on the real adapter', () => {
  it('blocks an outside paste into a page field and leaves a self-managed editor alone', () => {
    const records: Array<{ type: string; meta: unknown }> = [];
    const proctor = createProctor(
      {
        proctoring: { ...PROCTORING_OFF, blockCopyPaste: true },
        attemptKey: 'adapter-test',
        onEvent: (event) => records.push({ type: event.type, meta: event.meta }),
      },
      { ...createBrowserAdapter(), acquireExclusive: undefined },
    );
    proctor.start();
    const textarea = mount(document.createElement('textarea'));
    textarea.value = 'mine';
    const blocked = clipboardEvent(
      'paste',
      textarea,
      new FakeTransfer({ 'text/plain': 'from a chat window' }),
    );
    expect(blocked.defaultPrevented).toBe(true);
    expect(textarea.value).toBe('mine');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ type: 'paste_blocked' });
    // The length is recorded, the pasted text is not.
    expect(JSON.stringify(records[0])).not.toContain('chat window');

    const editor = mount(document.createElement('div'));
    editor.setAttribute(SELF_MANAGED_ATTR, 'self');
    const own = clipboardEvent('paste', editor, new FakeTransfer({ 'text/plain': 'handled by the editor' }));
    expect(own.defaultPrevented).toBe(false);
    expect(records).toHaveLength(1);

    proctor.stop();
    const after = clipboardEvent('paste', textarea, new FakeTransfer({ 'text/plain': 'after the test' }));
    expect(after.defaultPrevented).toBe(false);
  });

  it('copies inside the page into memory and pastes it back', () => {
    const proctor = createProctor(
      {
        proctoring: { ...PROCTORING_OFF, blockCopyPaste: true },
        attemptKey: 'adapter-test',
        onEvent: () => undefined,
      },
      { ...createBrowserAdapter(), acquireExclusive: undefined },
    );
    proctor.start();
    const source = mount(document.createElement('textarea'));
    source.value = 'x = compute()';
    source.setSelectionRange(4, 13);
    const transfer = new FakeTransfer();
    clipboardEvent('copy', source, transfer);
    // The system clipboard gets the notice, not the answer.
    expect(transfer.getData('text/plain')).toBe(CLIPBOARD_NOTICE);
    expect(JSON.stringify([...transfer.types.map((type) => transfer.getData(type))])).not.toContain(
      'compute',
    );

    const target = mount(document.createElement('textarea'));
    target.value = 'y = ';
    target.setSelectionRange(4, 4);
    clipboardEvent('paste', target, transfer);
    expect(target.value).toBe('y = compute()');
    proctor.stop();
  });
});
