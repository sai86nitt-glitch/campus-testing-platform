import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Ellipsis } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/render';
import {
  Button,
  DropdownMenu,
  Field,
  FileDropzone,
  IconButton,
  Input,
  MenuItem,
  RadioGroup,
  SortableTh,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Tabs,
  Td,
  useSort,
  useToast,
} from '.';

describe('Field', () => {
  it('connects label, error and hint to the control', () => {
    const { rerender } = render(
      <Field label="Email" hint="Work address" required>
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAccessibleDescription('Work address');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toBeRequired();

    rerender(
      <Field label="Email" hint="Work address" error="Enter a valid email address">
        <Input />
      </Field>,
    );
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription('Enter a valid email address Work address');
  });
});

describe('Button', () => {
  it('keeps focus but ignores clicks while loading', () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick}>
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    button.focus();
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('renders links for `to` and `href`', () => {
    renderWithProviders(
      <>
        <Button to="/admin/team">Team</Button>
        <Button href="/file.xlsx" download>
          Get file
        </Button>
      </>,
    );
    expect(screen.getByRole('link', { name: 'Team' })).toHaveAttribute('href', '/admin/team');
    expect(screen.getByRole('link', { name: 'Get file' })).toHaveAttribute('download');
  });
});

describe('Toast', () => {
  function Buttons() {
    const toast = useToast();
    return (
      <>
        <button onClick={() => toast.success('Saved')}>ok</button>
        <button onClick={() => toast.error('Failed', { description: 'Server is down' })}>bad</button>
      </>
    );
  }

  it('announces messages and removes them by itself, errors later, never while hovered', () => {
    vi.useFakeTimers();
    renderWithProviders(<Buttons />);
    const region = screen.getByRole('region', { name: 'Notifications' });
    fireEvent.click(screen.getByText('ok'));
    fireEvent.click(screen.getByText('bad'));
    expect(within(region).getByText('Saved').closest('[aria-live="polite"]')).not.toBeNull();
    expect(within(region).getByRole('alert')).toHaveTextContent('FailedServer is down');

    act(() => vi.advanceTimersByTime(5_000));
    expect(within(region).queryByText('Saved')).toBeNull();

    fireEvent.pointerEnter(within(region).getByRole('alert'));
    act(() => vi.advanceTimersByTime(60_000));
    expect(within(region).getByRole('alert')).toBeInTheDocument();
    fireEvent.pointerLeave(within(region).getByRole('alert'));
    act(() => vi.advanceTimersByTime(10_000));
    expect(within(region).queryByRole('alert')).toBeNull();
  });

  it('can be dismissed', async () => {
    const { user } = renderWithProviders(<Buttons />);
    await user.click(screen.getByText('ok'));
    await user.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  });
});

describe('DropdownMenu', () => {
  it('works from the keyboard and hands focus back before running the action', async () => {
    let focusedAtSelect: Element | null = null;
    const { user } = renderWithProviders(
      <DropdownMenu trigger={<Button>Actions</Button>}>
        <MenuItem>Open</MenuItem>
        <MenuItem disabled>Edit</MenuItem>
        <MenuItem onSelect={() => (focusedAtSelect = document.activeElement)}>Delete</MenuItem>
      </DropdownMenu>,
    );
    const trigger = screen.getByRole('button', { name: 'Actions' });
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Open' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Open' })).toHaveFocus();
    await user.keyboard('d');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(focusedAtSelect).toBe(trigger);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes on an outside click and ignores disabled items', async () => {
    const onSelect = vi.fn();
    const { user } = renderWithProviders(
      <>
        <DropdownMenu trigger={<IconButton label="Actions" icon={Ellipsis} />}>
          <MenuItem disabled onSelect={onSelect}>
            Edit
          </MenuItem>
        </DropdownMenu>
        <p>outside</p>
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.click(screen.getByText('outside'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('Tabs', () => {
  it('switches with the arrow keys and mounts only the selected panel', async () => {
    const { user } = renderWithProviders(
      <Tabs
        label="Views"
        tabs={[
          { value: 'a', label: 'Statement', panel: 'Panel A' },
          { value: 'b', label: 'Output', panel: 'Panel B' },
        ]}
      />,
    );
    await user.click(screen.getByRole('tab', { name: 'Statement' }));
    await user.keyboard('{ArrowRight}');
    const tab = screen.getByRole('tab', { name: 'Output', selected: true });
    expect(tab).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: 'Output' })).toHaveTextContent('Panel B');
    expect(screen.queryByText('Panel A')).not.toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Statement' })).toHaveFocus();
  });
});

describe('RadioGroup', () => {
  it('is a named group whose options carry their hints', async () => {
    const onValueChange = vi.fn();
    const { user } = renderWithProviders(
      <RadioGroup
        label="Access"
        options={[
          { value: 'open', label: 'Open link', hint: 'Anyone with the link' },
          { value: 'invite', label: 'Invite only' },
        ]}
        value="invite"
        onValueChange={onValueChange}
        error="Pick one"
      />,
    );
    expect(screen.getByRole('radiogroup', { name: 'Access' })).toHaveAccessibleDescription('Pick one');
    const open = screen.getByRole('radio', { name: 'Open link' });
    expect(open).toHaveAccessibleDescription('Anyone with the link');
    await user.click(open);
    expect(onValueChange).toHaveBeenCalledWith('open');
  });
});

describe('FileDropzone', () => {
  const setup = () => {
    const onFile = vi.fn();
    render(<FileDropzone label="Choose a file" accept={['.xlsx']} maxBytes={10} onFile={onFile} />);
    return { onFile, input: screen.getByLabelText(/Choose a file/) };
  };

  it('takes a file by drag and drop', () => {
    const { onFile, input } = setup();
    const file = new File(['ok'], 'Questions.XLSX');
    fireEvent.drop(input.closest('label')!, { dataTransfer: { files: [file] } });
    expect(onFile).toHaveBeenCalledWith(file);
  });

  it.each([
    [[new File(['x'], 'notes.pdf')], /not a supported file/],
    [[new File(['x'.repeat(11)], 'big.xlsx')], /The limit is 10 B/],
    [[new File([], 'empty.xlsx')], /is empty/],
    [[new File(['x'], 'a.xlsx'), new File(['x'], 'b.xlsx')], /one file at a time/],
  ])('refuses unusable files with a reason', (files, reason) => {
    const { onFile, input } = setup();
    fireEvent.drop(input.closest('label')!, { dataTransfer: { files } });
    expect(onFile).not.toHaveBeenCalled();
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription(reason);
  });
});

describe('sortable table', () => {
  const rows = [
    { name: 'Q10', score: 5 },
    { name: 'Q2', score: null },
    { name: 'Q1', score: 12 },
  ];
  const columns = {
    name: (r: (typeof rows)[number]) => r.name,
    score: (r: (typeof rows)[number]) => r.score,
  };

  function Example() {
    const { sorted, sort, toggleSort } = useSort(rows, columns);
    return (
      <Table label="Scores">
        <TableHead>
          <TableRow>
            <SortableTh sortKey="name" sort={sort} onSort={toggleSort}>
              Name
            </SortableTh>
            <SortableTh sortKey="score" sort={sort} onSort={toggleSort} numeric>
              Score
            </SortableTh>
          </TableRow>
        </TableHead>
        <TableBody>
          {sorted.map((row) => (
            <TableRow key={row.name}>
              <Td>{row.name}</Td>
              <Td numeric>{row.score}</Td>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }
  const names = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0]!.textContent);

  it('sorts numbers inside text naturally, keeps empty values last and reports the direction', async () => {
    const { user } = renderWithProviders(<Example />);
    expect(names()).toEqual(['Q10', 'Q2', 'Q1']);
    await user.click(screen.getByRole('button', { name: 'Name' }));
    expect(names()).toEqual(['Q1', 'Q2', 'Q10']);
    await user.click(screen.getByRole('button', { name: 'Score' }));
    expect(names()).toEqual(['Q10', 'Q1', 'Q2']);
    await user.click(screen.getByRole('button', { name: 'Score' }));
    expect(names()).toEqual(['Q1', 'Q10', 'Q2']);
    expect(screen.getByRole('columnheader', { name: 'Score' })).toHaveAttribute('aria-sort', 'descending');
  });
});
