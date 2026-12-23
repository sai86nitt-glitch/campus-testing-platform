/**
 * The clipboard policy inside the CodeMirror 6 code editor. Pass the result to the `extensions` prop of
 * CodeEditor:
 *
 *   <CodeEditor extensions={proctorClipboard(session.editorClipboard)} … />
 *
 * - copy and cut keep the text in the internal clipboard and write only a notice and a marker to the system
 *   clipboard;
 * - paste inserts the internal text with CodeMirror's own multi-cursor and line-wise behaviour, in a normal
 *   transaction, so undo works; pasting anything else is blocked and recorded with its length;
 * - dragging text out of or into the editor is blocked.
 *
 * The editor root gets data-proctor-clipboard="self", which tells the document-level handlers of the proctor
 * to leave clipboard and drag events inside the editor to this extension.
 *
 * This file is not exported from the engine's index: importing it pulls in CodeMirror.
 */
import { EditorSelection, Prec, type EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { SELF_MANAGED_ATTR } from './browser-adapter';
import { CLIPBOARD_MARKER_MIME, CLIPBOARD_NOTICE } from './clipboard';
import type { EditorClipboardSource } from './types';

interface Copied {
  text: string;
  ranges: { from: number; to: number }[];
  linewise: boolean;
}

/** The rules of @codemirror/view's own copiedRange(): the selected ranges, or whole lines without a selection. */
function copiedRange(state: EditorState): Copied {
  const content: string[] = [];
  const ranges: { from: number; to: number }[] = [];
  let linewise = false;
  for (const range of state.selection.ranges) {
    if (!range.empty) {
      content.push(state.sliceDoc(range.from, range.to));
      ranges.push({ from: range.from, to: range.to });
    }
  }
  if (content.length === 0) {
    let upto = -1;
    for (const { from } of state.selection.ranges) {
      const line = state.doc.lineAt(from);
      if (line.number > upto) {
        content.push(line.text);
        ranges.push({ from: line.from, to: Math.min(state.doc.length, line.to + 1) });
      }
      upto = line.number;
    }
    linewise = true;
  }
  return { text: content.join(state.lineBreak), ranges, linewise };
}

/** The rules of @codemirror/view's own doPaste(): one clipboard line per cursor when the counts match. */
function pasteInternal(view: EditorView, input: string, linewiseCopy: boolean): void {
  const { state } = view;
  const text = state.toText(input);
  const byLine = text.lines === state.selection.ranges.length;
  const linewise = linewiseCopy && state.selection.ranges.every((range) => range.empty);
  let index = 1;
  let spec;
  if (linewise) {
    let lastLine = -1;
    spec = state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      if (line.from === lastLine) return { range };
      lastLine = line.from;
      const insert = state.toText((byLine ? text.line(index++).text : input) + state.lineBreak);
      return {
        changes: { from: line.from, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
    });
  } else if (byLine) {
    spec = state.changeByRange((range) => {
      const line = text.line(index++);
      return {
        changes: { from: range.from, to: range.to, insert: line.text },
        range: EditorSelection.cursor(range.from + line.length),
      };
    });
  } else {
    spec = state.replaceSelection(text);
  }
  view.dispatch(spec, { userEvent: 'input.paste', scrollIntoView: true });
}

function writeMarker(event: ClipboardEvent, marker: string): void {
  const transfer = event.clipboardData;
  if (!transfer) return;
  transfer.clearData();
  transfer.setData('text/plain', CLIPBOARD_NOTICE);
  try {
    transfer.setData(CLIPBOARD_MARKER_MIME, marker);
  } catch {
    // The notice text alone identifies our own copy.
  }
}

/** Returns no extension when the test does not block copy and paste. */
export function proctorClipboard(source: EditorClipboardSource | null | undefined): Extension {
  if (!source || !source.isEnabled('paste_blocked')) return [];
  const { clipboard } = source;

  const copyOrCut = (event: ClipboardEvent, view: EditorView, cut: boolean): boolean => {
    event.preventDefault();
    const { text, ranges, linewise } = copiedRange(view.state);
    if (!text && !linewise) return true;
    clipboard.set(text, linewise);
    writeMarker(event, clipboard.marker);
    if (cut && !view.state.readOnly) {
      view.dispatch({ changes: ranges, scrollIntoView: true, userEvent: 'delete.cut' });
    }
    // Handled: CodeMirror's built-in copy, which would put the code on the system clipboard, does not run.
    return true;
  };

  return [
    EditorView.editorAttributes.of({ [SELF_MANAGED_ATTR]: 'self' }),
    Prec.highest(
      EditorView.domEventHandlers({
        copy: (event, view) => copyOrCut(event, view, false),
        cut: (event, view) => copyOrCut(event, view, true),
        paste(event, view) {
          event.preventDefault();
          const transfer = event.clipboardData;
          const types = transfer ? Array.from(transfer.types) : [];
          const text = transfer ? transfer.getData('text/plain') : '';
          const marker =
            transfer && types.includes(CLIPBOARD_MARKER_MIME)
              ? transfer.getData(CLIPBOARD_MARKER_MIME)
              : null;
          const payload = { text, marker, types, files: transfer ? transfer.files.length : 0 };
          if (clipboard.isOwn(payload)) {
            if (clipboard.has() && !view.state.readOnly) {
              pasteInternal(view, clipboard.text, clipboard.linewise);
            }
          } else if (clipboard.isExternal(payload)) {
            source.report('paste_blocked', {
              length: text.length,
              types: types.join(',').slice(0, 120),
              files: payload.files,
              target: 'code_editor',
            });
          }
          return true;
        },
        dragstart(event) {
          // No dragging code out of the editor. This also switches off CodeMirror's drag-to-move.
          event.preventDefault();
          return true;
        },
        dragover(event) {
          // Keeps `drop` firing, so that the attempt can be recorded.
          event.preventDefault();
          return true;
        },
        drop(event) {
          event.preventDefault();
          const transfer = event.dataTransfer;
          source.report('drop_blocked', {
            length: transfer ? transfer.getData('text/plain').length : 0,
            types: transfer ? Array.from(transfer.types).join(',').slice(0, 120) : '',
            files: transfer ? transfer.files.length : 0,
            target: 'code_editor',
          });
          return true;
        },
      }),
    ),
  ];
}
