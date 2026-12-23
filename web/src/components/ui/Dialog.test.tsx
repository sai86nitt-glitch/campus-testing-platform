import { useState } from 'react';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/render';
import { Button } from './Button';
import { Dialog, type DialogProps } from './Dialog';
import { DropdownMenu, MenuItem } from './DropdownMenu';
import { useConfirm } from './ConfirmDialog';
import { Input } from './Input';

function Example(props: Partial<DialogProps>) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="page">
      <button onClick={() => setOpen(true)}>Open</button>
      <button>Behind</button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Edit name"
        description="Shown to candidates."
        footer={<Button type="submit">Save</Button>}
        {...props}
      >
        {props.children ?? (
          <>
            <input aria-label="First" />
            <input aria-label="Second" />
          </>
        )}
      </Dialog>
    </div>
  );
}

const focused = () =>
  document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;

describe('Dialog', () => {
  it('is labelled, focuses its first field and restores focus and the page on Esc', async () => {
    const { user } = renderWithProviders(<Example />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);

    const dialog = screen.getByRole('dialog', { name: 'Edit name' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription('Shown to candidates.');
    expect(screen.getByLabelText('First')).toHaveFocus();
    expect(screen.getByTestId('page').closest('[inert]')).not.toBeNull();
    expect(document.documentElement.style.overflow).toBe('hidden');

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(document.querySelector('[inert]')).toBeNull();
    expect(document.documentElement.style.overflow).toBe('');
  });

  it('keeps Tab and Shift+Tab inside', async () => {
    const { user } = renderWithProviders(<Example />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const order = [];
    for (let i = 0; i < 4; i++) {
      await user.tab();
      order.push(focused());
    }
    expect(order).toEqual(['Second', 'Save', 'Close', 'First']);
    await user.tab({ shift: true });
    await user.tab({ shift: true });
    expect(focused()).toBe('Save');
  });

  it('cannot be left with Esc or a close button when it is not dismissible', async () => {
    const { user } = renderWithProviders(<Example dismissible={false} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  });

  it('submits as a form with Enter, but not while the submit button is loading', async () => {
    const onSubmit = vi.fn();
    const { user } = renderWithProviders(<Example onSubmit={onSubmit} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');

    onSubmit.mockClear();
    const busy = renderWithProviders(
      <Dialog
        open
        onClose={() => undefined}
        onSubmit={onSubmit}
        title="Busy"
        footer={
          <Button type="submit" loading>
            Save it
          </Button>
        }
      >
        <Input aria-label="Only" />
      </Dialog>,
    );
    screen.getByLabelText('Only').focus();
    await busy.user.keyboard('{Enter}');
    await busy.user.click(screen.getByRole('button', { name: 'Save it' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('gives Esc to an open menu first', async () => {
    const { user } = renderWithProviders(
      <Example>
        <DropdownMenu trigger={<Button>More</Button>}>
          <MenuItem>Duplicate</MenuItem>
        </DropdownMenu>
      </Example>,
    );
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'More' }));
    // Rendered inside the dialog, where it is not inert.
    expect(
      screen.getByRole('menuitem', { name: 'Duplicate' }).closest('[data-floating-root]'),
    ).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
  });
});

describe('useConfirm()', () => {
  function Ask({ answers }: { answers: boolean[] }) {
    const confirm = useConfirm();
    return (
      <Example>
        <button
          onClick={async () =>
            answers.push(
              await confirm({
                title: 'Delete it?',
                message: 'For good.',
                confirmLabel: 'Delete',
                tone: 'danger',
              }),
            )
          }
        >
          Ask
        </button>
      </Example>
    );
  }

  it('resolves with the answer; Esc counts as no and closes only the question', async () => {
    const answers: boolean[] = [];
    const { user } = renderWithProviders(<Ask answers={answers} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));

    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete it?' })).toHaveAccessibleDescription('For good.');
    // Destructive: Enter pressed too early must not confirm.
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(answers).toEqual([false]);
    expect(screen.getByRole('dialog', { name: 'Edit name' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(answers).toEqual([false, true]);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
