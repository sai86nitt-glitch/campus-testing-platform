import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { redo, undo } from '@codemirror/commands';
import { EditorView, keymap } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import '../python/editorTestSetup';
import { CodeEditor, type CodeEditorProps } from './CodeEditor';
import { Field } from './ui/Field';

const box = () => screen.getByRole('textbox');
const view = () => EditorView.findFromDOM(box())!;
const text = () => view().state.doc.toString();
/** jsdom has no layout, so typing goes in as CodeMirror's own input transaction. */
const type = (insert: string) =>
  view().dispatch(view().state.replaceSelection(insert), { userEvent: 'input.type' });
const cursor = (anchor: number, head = anchor) => view().dispatch({ selection: { anchor, head } });

function Controlled({ start = '', ...props }: { start?: string } & Partial<CodeEditorProps>) {
  const [value, setValue] = useState(start);
  return (
    <>
      <CodeEditor ariaLabel="Code" value={value} onChange={setValue} {...props} />
      <button onClick={() => setValue(start)}>Reset</button>
      <output>{value}</output>
    </>
  );
}

describe('CodeEditor', () => {
  it('shows the value under its accessible name', () => {
    render(<CodeEditor ariaLabel="Solution" value={'print(1)\nprint(2)'} />);
    expect(screen.getByRole('textbox', { name: 'Solution' })).toHaveTextContent('print(1)print(2)');
  });

  it('reports edits and keeps the cursor and the undo history while the parent updates', async () => {
    render(<Controlled start="ab" />);
    cursor(1);
    type('1');
    type('2');
    expect(await screen.findByText('a12b')).toBeInTheDocument();
    expect(text()).toBe('a12b');
    expect(view().state.selection.main.head).toBe(3);
    undo(view());
    expect(text()).toBe('ab');
    redo(view());
    expect(text()).toBe('a12b');
  });

  it('applies a value from outside without reporting it, and lets the user undo it', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<CodeEditor ariaLabel="Code" value="starter" onChange={onChange} />);
    type('my work ');
    onChange.mockClear();
    rerender(<CodeEditor ariaLabel="Code" value="my work starter" onChange={onChange} />);
    rerender(<CodeEditor ariaLabel="Code" value="starter" onChange={onChange} />);
    expect(text()).toBe('starter');
    expect(onChange).not.toHaveBeenCalled();
    undo(view());
    expect(text()).toBe('my work starter');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('my work starter');
  });

  it('resets to the starter code', async () => {
    render(<Controlled start="starter" />);
    type('x');
    await userEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    expect(text()).toBe('starter');
  });

  it('does not lose keystrokes when the parent hands back an older text', () => {
    const { rerender } = render(<CodeEditor ariaLabel="Code" value="" />);
    type('a');
    type('b');
    rerender(<CodeEditor ariaLabel="Code" value="a" />);
    expect(text()).toBe('ab');
    rerender(<CodeEditor ariaLabel="Code" value="ab" />);
    // Now it is a real change again.
    rerender(<CodeEditor ariaLabel="Code" value="a" />);
    expect(text()).toBe('a');
  });

  it('treats Windows line endings as the same text', () => {
    const { rerender } = render(<CodeEditor ariaLabel="Code" value={'a\r\nb'} />);
    expect(text()).toBe('a\nb');
    cursor(3);
    rerender(<CodeEditor ariaLabel="Code" value={'a\nb'} />);
    expect(view().state.selection.main.head).toBe(3);
  });

  it('indents with Tab to multiples of four, outdents with Shift+Tab, and leaves after Escape', async () => {
    const user = userEvent.setup();
    render(<Controlled start="x" autoFocus />);
    expect(box()).toHaveFocus();
    cursor(1);
    await user.keyboard('{Tab}');
    expect(text()).toBe('x   ');
    cursor(0, 1);
    await user.keyboard('{Tab}');
    expect(text()).toBe('    x   ');
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(text()).toBe('x   ');
    expect(box()).toHaveFocus();
    // CodeMirror looks at keyCode here, which user-event leaves at 0. Not prevented: the browser moves on.
    fireEvent.keyDown(box(), { key: 'Escape', keyCode: 27 });
    expect(fireEvent.keyDown(box(), { key: 'Tab', keyCode: 9 })).toBe(true);
    expect(text()).toBe('x   ');
  });

  it('read-only: cannot be edited, still takes focus, and lets Tab pass', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CodeEditor ariaLabel="Code" value="print(1)" readOnly />);
    expect(box()).toHaveAttribute('contenteditable', 'false');
    expect(box()).toHaveAttribute('aria-readonly', 'true');
    await user.tab();
    expect(box()).toHaveFocus();
    await user.keyboard('{Tab}{Enter}');
    expect(text()).toBe('print(1)');
    rerender(<CodeEditor ariaLabel="Code" value="print(1)" />);
    expect(box()).toHaveAttribute('contenteditable', 'true');
  });

  it('gives extensions precedence and applies new ones', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    const onEnter = (name: string) => keymap.of([{ key: 'Enter', run: () => !!seen.push(name) }]);
    const { rerender } = render(
      <CodeEditor ariaLabel="Code" value="" autoFocus extensions={onEnter('one')} />,
    );
    await user.keyboard('{Enter}');
    rerender(<CodeEditor ariaLabel="Code" value="" extensions={onEnter('two')} />);
    await user.keyboard('{Enter}');
    expect(seen).toEqual(['one', 'two']);
    expect(text()).toBe('');
  });

  it('takes the error state and description of a Field', () => {
    render(
      <Field label="Reference solution" error="Enter a program">
        <CodeEditor ariaLabel="Reference solution" value="" />
      </Field>,
    );
    expect(box()).toHaveAttribute('aria-invalid', 'true');
    expect(box()).toHaveAccessibleDescription(/Enter a program/);
  });
});
