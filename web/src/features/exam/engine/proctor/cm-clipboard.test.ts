import { EditorSelection, EditorState, type SelectionRange } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { afterEach, describe, expect, it } from 'vitest';
import { PROCTORING_OFF } from '../testing/fakes';
import { FakeAdapter } from '../testing/fake-adapter';
import { SELF_MANAGED_ATTR, createBrowserAdapter } from './browser-adapter';
import { CLIPBOARD_MARKER_MIME, CLIPBOARD_NOTICE } from './clipboard';
import { proctorClipboard } from './cm-clipboard';
import { createProctor } from './proctor';
import type { Proctor } from './types';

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

type Recorded = { type: string; meta: Record<string, unknown> | null | undefined };

function proctorWith(blockCopyPaste: boolean, adapter = new FakeAdapter().withoutLocks()) {
  const records: Recorded[] = [];
  const proctor = createProctor(
    {
      proctoring: { ...PROCTORING_OFF, blockCopyPaste },
      attemptKey: 'cm-test',
      onEvent: (event) => records.push({ type: event.type, meta: event.meta }),
    },
    adapter,
  );
  proctor.start();
  return { proctor, records };
}

const views: EditorView[] = [];

function editor(doc: string, source: Proctor | null, at?: EditorSelection | SelectionRange): EditorView {
  const selection = at === undefined || at instanceof EditorSelection ? at : EditorSelection.create([at]);
  const parent = document.body.appendChild(document.createElement('div'));
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection,
      extensions: [history(), EditorState.allowMultipleSelections.of(true), proctorClipboard(source)],
    }),
  });
  views.push(view);
  return view;
}

function fire(view: EditorView, type: string, transfer = new FakeTransfer()): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const property = type === 'copy' || type === 'cut' || type === 'paste' ? 'clipboardData' : 'dataTransfer';
  Object.defineProperty(event, property, { value: transfer });
  view.contentDOM.dispatchEvent(event);
  return event;
}

const everything = (transfer: FakeTransfer) =>
  transfer.types.map((type) => transfer.getData(type)).join('\n');

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  document.body.innerHTML = '';
});

describe('proctorClipboard', () => {
  it('is no extension at all when the test does not block copy and paste, or without a source', () => {
    const { proctor } = proctorWith(false);
    expect(proctorClipboard(proctor)).toEqual([]);
    expect(proctorClipboard(null)).toEqual([]);
    expect(proctorClipboard(undefined)).toEqual([]);
    const view = editor('print(1)', proctor);
    expect(view.dom.hasAttribute(SELF_MANAGED_ATTR)).toBe(false);
  });

  it('marks the editor as handling its own clipboard', () => {
    const { proctor } = proctorWith(true);
    const view = editor('print(1)', proctor);
    expect(view.dom.getAttribute(SELF_MANAGED_ATTR)).toBe('self');
  });

  it('copy keeps the code in memory and gives the system clipboard only the notice and the marker', () => {
    const { proctor, records } = proctorWith(true);
    const view = editor('secret = solve()\n', proctor, EditorSelection.single(9, 16));
    const transfer = new FakeTransfer();
    const event = fire(view, 'copy', transfer);
    expect(event.defaultPrevented).toBe(true);
    expect(proctor.clipboard.text).toBe('solve()');
    expect(proctor.clipboard.linewise).toBe(false);
    expect(transfer.getData('text/plain')).toBe(CLIPBOARD_NOTICE);
    expect(transfer.getData(CLIPBOARD_MARKER_MIME)).toBe(proctor.clipboard.marker);
    expect(everything(transfer)).not.toContain('solve');
    expect(view.state.doc.toString()).toBe('secret = solve()\n');
    expect(records).toEqual([]);
  });

  it('cut removes the selection in a transaction that undo brings back', () => {
    const { proctor } = proctorWith(true);
    const view = editor('abcdef', proctor, EditorSelection.single(2, 4));
    const transfer = new FakeTransfer();
    fire(view, 'cut', transfer);
    expect(view.state.doc.toString()).toBe('abef');
    expect(proctor.clipboard.text).toBe('cd');
    expect(everything(transfer)).not.toContain('cd');
    undo(view);
    expect(view.state.doc.toString()).toBe('abcdef');
  });

  it('pastes the text copied inside the test, here and from a page field', () => {
    const adapter = new FakeAdapter().withoutLocks();
    const { proctor, records } = proctorWith(true, adapter);
    const view = editor('x = 1\n', proctor, EditorSelection.single(0, 5));
    const transfer = new FakeTransfer();
    fire(view, 'copy', transfer);
    view.dispatch({ selection: EditorSelection.cursor(6) });
    const paste = fire(view, 'paste', transfer);
    expect(paste.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('x = 1\nx = 1');
    undo(view);
    expect(view.state.doc.toString()).toBe('x = 1\n');

    // Copied in a text field of the page (the document-level handler), pasted into the editor.
    proctor.clipboard.set('from the essay field', false);
    fire(
      view,
      'paste',
      new FakeTransfer({ 'text/plain': CLIPBOARD_NOTICE, [CLIPBOARD_MARKER_MIME]: proctor.clipboard.marker }),
    );
    expect(view.state.doc.toString()).toBe('x = 1\nfrom the essay field');
    expect(records).toEqual([]);
  });

  it('copies whole lines without a selection and pastes them as lines', () => {
    const { proctor } = proctorWith(true);
    const view = editor('first\nsecond\nthird', proctor, EditorSelection.cursor(8));
    const transfer = new FakeTransfer();
    fire(view, 'copy', transfer);
    expect(proctor.clipboard.text).toBe('second');
    expect(proctor.clipboard.linewise).toBe(true);
    view.dispatch({ selection: EditorSelection.cursor(2) });
    fire(view, 'paste', transfer);
    expect(view.state.doc.toString()).toBe('second\nfirst\nsecond\nthird');
  });

  it('pastes one copied line per cursor when the counts match', () => {
    const { proctor } = proctorWith(true);
    const view = editor('a = \nb = ', proctor);
    proctor.clipboard.set('1\n2', false);
    view.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(4), EditorSelection.cursor(9)]),
    });
    fire(
      view,
      'paste',
      new FakeTransfer({ 'text/plain': CLIPBOARD_NOTICE, [CLIPBOARD_MARKER_MIME]: proctor.clipboard.marker }),
    );
    expect(view.state.doc.toString()).toBe('a = 1\nb = 2');
  });

  it('blocks a paste from outside and records its length, never its content', () => {
    const { proctor, records } = proctorWith(true);
    const view = editor('def solve():\n    pass\n', proctor, EditorSelection.cursor(0));
    const outside = 'def solve():\n    return answer_from_the_internet()\n';
    const event = fire(
      view,
      'paste',
      new FakeTransfer({ 'text/plain': outside, 'text/html': `<pre>${outside}</pre>` }),
    );
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('def solve():\n    pass\n');
    expect(records).toEqual([
      {
        type: 'paste_blocked',
        meta: { length: outside.length, types: 'text/plain,text/html', files: 0, target: 'code_editor' },
      },
    ]);
    expect(JSON.stringify(records)).not.toContain('answer_from_the_internet');
  });

  it('knows its own copy by the notice text when a clipboard manager dropped the marker format', () => {
    const { proctor, records } = proctorWith(true);
    const view = editor('', proctor);
    proctor.clipboard.set('mine', false);
    fire(view, 'paste', new FakeTransfer({ 'text/plain': CLIPBOARD_NOTICE }));
    expect(view.state.doc.toString()).toBe('mine');
    expect(records).toEqual([]);
  });

  it('pastes nothing, and reports nothing, when the clipboard holds the notice of an earlier page load', () => {
    const { proctor, records } = proctorWith(true);
    const view = editor('kept', proctor, EditorSelection.single(0, 4));
    // Copied before a reload: the marker is ours, but the text that was in memory is gone.
    const event = fire(
      view,
      'paste',
      new FakeTransfer({ 'text/plain': CLIPBOARD_NOTICE, [CLIPBOARD_MARKER_MIME]: 'ctp:before-the-reload' }),
    );
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('kept');
    expect(records).toEqual([]);
  });

  it('blocks dragging code out of the editor and dropping anything into it', () => {
    const { proctor, records } = proctorWith(true);
    const view = editor('print(1)', proctor, EditorSelection.single(0, 8));
    expect(fire(view, 'dragstart').defaultPrevented).toBe(true);
    const drop = fire(view, 'drop', new FakeTransfer({ 'text/plain': 'dropped text' }));
    expect(drop.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('print(1)');
    expect(records).toEqual([
      { type: 'drop_blocked', meta: { length: 12, types: 'text/plain', files: 0, target: 'code_editor' } },
    ]);
  });

  it('is the only handler of the editor: the document-level proctor does not report the same paste twice', () => {
    const { proctor, records } = proctorWith(true, {
      ...createBrowserAdapter(),
      acquireExclusive: undefined,
    } as unknown as FakeAdapter);
    const view = editor('', proctor);
    fire(view, 'paste', new FakeTransfer({ 'text/plain': 'outside text' }));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ type: 'paste_blocked', meta: { target: 'code_editor' } });
    proctor.stop();
  });
});
