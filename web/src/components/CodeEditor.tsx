import { useId, useLayoutEffect, useRef, type CSSProperties } from 'react';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  isolateHistory,
} from '@codemirror/commands';
import { python } from '@codemirror/lang-python';
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  Annotation,
  Compartment,
  countColumn,
  EditorSelection,
  EditorState,
  type Extension,
} from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  type Command,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { cn } from '../lib/cn';
import { useFieldControl } from './ui/Field';

export interface CodeEditorProps {
  value: string;
  /** Called with the whole text after every edit, undo and redo. Not for changes that come through `value`. */
  onChange?: (value: string) => void;
  /** Shows code that can be selected, copied and scrolled but not edited. */
  readOnly?: boolean;
  /** CSS lengths. The editor grows with its content between the two. Default minimum: "12rem". */
  minHeight?: string;
  maxHeight?: string;
  /** Fills the height of the parent instead, e.g. one side of a split view. */
  fill?: boolean;
  /** The editor is not a native control, so a <label> does not name it. */
  ariaLabel: string;
  autoFocus?: boolean;
  /**
   * Extra CodeMirror extensions. They take precedence over the built-in key bindings and handlers. Keep the
   * array stable (module constant or useMemo): a new one reconfigures the editor.
   */
  extensions?: Extension;
  className?: string;
}

const TAB_SIZE = 4;
const NO_EXTENSIONS: Extension = [];

/**
 * Python code editor (CodeMirror 6).
 *
 * `value` is controlled: a different value replaces the text and can be undone like an edit. To show another
 * document (the next question), remount with a `key`, or undo would bring the previous one back.
 *
 * Tab indents. Escape followed by Tab leaves the editor. In fullscreen the browser takes Escape for itself;
 * there Ctrl+M (Shift+Option+M on a Mac) switches Tab to moving the focus.
 *
 * There is no code completion, on purpose: this is an assessment.
 */
export function CodeEditor({
  value,
  onChange,
  readOnly = false,
  minHeight = '12rem',
  maxHeight,
  fill = false,
  ariaLabel,
  autoFocus = false,
  extensions = NO_EXTENSIONS,
  className,
}: CodeEditorProps) {
  const field = useFieldControl();
  const { id, 'aria-describedby': describedBy, 'aria-invalid': invalid, 'aria-required': required } = field;

  const hintId = useId();
  const describedByAll = cn(describedBy, !readOnly && hintId);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const slots = useRef({ mode: new Compartment(), attributes: new Compartment(), extra: new Compartment() });
  /** Texts reported through onChange that have not come back through `value` yet. */
  const unconfirmed = useRef<string[]>([]);
  const latestOnChange = useRef(onChange);
  useLayoutEffect(() => {
    latestOnChange.current = onChange;
  });

  const mode = modeExtension(readOnly);
  const attributes = EditorView.contentAttributes.of({
    'aria-label': ariaLabel,
    ...(id && { id }),
    ...(describedByAll && { 'aria-describedby': describedByAll }),
    ...(invalid && { 'aria-invalid': 'true' }),
    ...(required && { 'aria-required': 'true' }),
    ...(readOnly && { 'aria-readonly': 'true', tabindex: '0' }),
  });

  // The first render's props; the effects below apply later changes.
  const initial = useRef({ value, mode, attributes, extensions, autoFocus });
  useLayoutEffect(() => {
    const start = initial.current;
    const { mode, attributes, extra } = slots.current;
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: start.value,
        extensions: [
          extra.of(start.extensions),
          mode.of(start.mode),
          attributes.of(start.attributes),
          baseExtensions,
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.some((tr) => tr.annotation(fromProps))) return;
            const text = update.state.doc.toString();
            unconfirmed.current.push(text);
            if (unconfirmed.current.length > 100) unconfirmed.current.shift();
            latestOnChange.current?.(text);
          }),
        ],
      }),
    });
    view.current = editor;
    if (start.autoFocus) editor.focus();
    return () => {
      editor.destroy();
      view.current = null;
      unconfirmed.current = [];
    };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const next = value.replace(/\r\n?/g, '\n');
    const shown = editor.state.doc.toString();
    if (next === shown) {
      unconfirmed.current = [];
      return;
    }
    // A parent that updates late hands back text the user has typed past already. Applying it would undo
    // their last keystrokes, so only text that did not come from this editor counts as a change.
    const echo = unconfirmed.current.lastIndexOf(next);
    if (echo >= 0) {
      unconfirmed.current.splice(0, echo + 1);
      return;
    }
    unconfirmed.current = [];
    editor.dispatch({
      changes: difference(shown, next),
      annotations: [fromProps.of(true), isolateHistory.of('full')],
    });
  }, [value]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: slots.current.mode.reconfigure(modeExtension(readOnly)) });
  }, [readOnly]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: slots.current.attributes.reconfigure(attributes) });
    // `attributes` is a new object on every render; these are what it is made of.
  }, [ariaLabel, id, describedByAll, invalid, required, readOnly]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: slots.current.extra.reconfigure(extensions) });
  }, [extensions]);

  return (
    <div
      style={
        {
          '--editor-min': fill ? '0' : minHeight,
          '--editor-max': fill ? '100%' : (maxHeight ?? 'none'),
          '--editor-height': fill ? '100%' : 'auto',
        } as CSSProperties
      }
      className={cn(
        'min-w-0 overflow-hidden rounded-lg border bg-surface focus-within:outline-2 focus-within:-outline-offset-1',
        invalid
          ? 'border-danger focus-within:outline-danger'
          : 'border-line-control focus-within:border-accent focus-within:outline-accent',
        fill && 'h-full',
        className,
      )}
    >
      <div ref={host} className={cn(fill && 'h-full')} />
      {!readOnly && (
        // Not "press Escape": in a fullscreen exam that leaves fullscreen, which is recorded.
        <span id={hintId} className="sr-only">
          Tab indents the code. To move on with Tab, press Control M first, or Shift Option M on a Mac.
        </span>
      )}
    </div>
  );
}

/** Marks changes that came through the `value` prop. */
const fromProps = Annotation.define<boolean>();

/** The smallest replacement, so that the cursor and the scroll position survive when most of the text stays. */
function difference(from: string, to: string) {
  const limit = Math.min(from.length, to.length);
  let start = 0;
  while (start < limit && from[start] === to[start]) start++;
  let end = 0;
  while (end < limit - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

/** With text selected Tab indents its lines; otherwise it inserts spaces up to the next tab stop. */
const indentWithSpaces: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore(view);
  view.dispatch(
    state.changeByRange((range) => {
      const line = state.doc.lineAt(range.head);
      const column = countColumn(line.text, TAB_SIZE, range.head - line.from);
      const insert = ' '.repeat(TAB_SIZE - (column % TAB_SIZE));
      return {
        changes: { from: range.head, insert },
        range: EditorSelection.cursor(range.head + insert.length),
      };
    }),
    { scrollIntoView: true, userEvent: 'input.indent' },
  );
  return true;
};

const editing: Extension = [
  EditorState.readOnly.of(false),
  history(),
  drawSelection(),
  highlightActiveLine(),
  highlightActiveLineGutter(),
  indentOnInput(),
  closeBrackets(),
  EditorState.allowMultipleSelections.of(true),
  keymap.of([
    ...closeBracketsKeymap,
    ...historyKeymap,
    // CodeMirror does this too, but not for an Escape that also clears a selection.
    { key: 'Escape', run: (view) => (view.setTabFocusMode(2000), false) },
    { key: 'Tab', run: indentWithSpaces, shift: indentLess },
    ...defaultKeymap,
  ]),
];

// Not editable, so there is no caret and no on-screen keyboard. It stays focusable through tabindex (see
// `attributes`), which keeps keyboard scrolling and select-all working; Tab moves on as usual.
const viewing: Extension = [
  EditorState.readOnly.of(true),
  EditorView.editable.of(false),
  keymap.of(defaultKeymap),
];

const modeExtension = (readOnly: boolean) => (readOnly ? viewing : editing);

// Every colour is a design token with at least 4.5:1 on white. Few, so that the code stays calm.
const colours = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: 'var(--color-accent-strong)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--color-success-ink)' },
  { tag: [tags.number, tags.bool, tags.null, tags.escape], color: 'var(--color-warning-ink)' },
  { tag: tags.comment, color: 'var(--color-ink-muted)', fontStyle: 'italic' },
  {
    tag: [tags.definition(tags.function(tags.variableName)), tags.definition(tags.className)],
    fontWeight: '600',
  },
  { tag: tags.meta, color: 'var(--color-ink-secondary)' },
  { tag: tags.invalid, color: 'var(--color-danger-ink)' },
]);

const theme = EditorView.theme({
  '&': {
    height: 'var(--editor-height)',
    maxHeight: 'var(--editor-max)',
    fontSize: '14px',
    color: 'var(--color-ink)',
    backgroundColor: 'var(--color-surface)',
  },
  // The frame around the editor shows the focus.
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.6',
    // Ligatures would show != and <= as single glyphs that are not on the keyboard.
    fontVariantLigatures: 'none',
  },
  '.cm-content, .cm-gutter': { minHeight: 'var(--editor-min)' },
  '.cm-content': { padding: '10px 0', caretColor: 'var(--color-ink)' },
  '.cm-line': { padding: '0 16px 0 10px' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-canvas)',
    color: 'var(--color-ink-muted)',
    borderRight: '1px solid var(--color-line)',
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '40px', padding: '0 10px 0 8px' },
  // Only where typing goes. Translucent, because the selection is drawn behind it.
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--color-subtle) 60%, transparent)',
  },
  '&.cm-focused .cm-activeLineGutter': { backgroundColor: 'var(--color-subtle)', color: 'var(--color-ink)' },
  '.cm-cursor': { borderLeftColor: 'var(--color-ink)', borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--color-accent-line)',
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--color-accent-soft)',
    outline: '1px solid var(--color-accent-line)',
  },
  '&.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: 'var(--color-danger-soft)',
    outline: '1px solid var(--color-danger-line)',
  },
});

const baseExtensions: Extension = [
  lineNumbers(),
  highlightSpecialChars(),
  bracketMatching(),
  python(),
  indentUnit.of(' '.repeat(TAB_SIZE)),
  EditorState.tabSize.of(TAB_SIZE),
  syntaxHighlighting(colours),
  theme,
];
