import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiFailure, mockApi } from '../../../test/mockApi';
import { renderWithProviders } from '../../../test/render';
import { testDetail } from './testData';
import TestsPage from './TestsPage';

const java = testDetail({ id: 1, title: 'Java basics', status: 'draft' });
const python = testDetail({
  id: 2,
  title: 'Python drive',
  status: 'published',
  candidateCount: 40,
  startedCount: 12,
  inProgressCount: 2,
  submittedCount: 10,
});

const render = () => renderWithProviders(<TestsPage />, { path: '/admin', at: '/admin' });
const titles = () =>
  within(screen.getByRole('table'))
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('TestsPage', () => {
  it('filters by title and status, and offers a way back when nothing matches', async () => {
    mockApi({ 'GET /api/admin/tests': { tests: [java, python] } });
    const { user } = render();
    await screen.findByRole('table');

    await user.type(screen.getByLabelText('Search tests'), 'PYTH');
    await waitFor(() => expect(titles()).toEqual(['Python drive']));

    await user.selectOptions(screen.getByLabelText('Status'), 'draft');
    await user.click(await screen.findByRole('button', { name: 'Show all tests' }));
    await waitFor(() => expect(titles()).toHaveLength(2));
  });

  it('explains the steps when there is no test yet', async () => {
    mockApi({ 'GET /api/admin/tests': { tests: [] } });
    render();
    expect(await screen.findByText('Set up your first test')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('creates a test from a title and a duration and opens it', async () => {
    const server = mockApi({
      'GET /api/admin/tests': { tests: [java] },
      'POST /api/admin/tests': { test: testDetail({ id: 9 }) },
    });
    const { user, router } = render();
    await user.click(await screen.findByRole('button', { name: 'New test' }));
    const duration = screen.getByLabelText('Duration in minutes');
    await user.clear(duration);
    await user.click(screen.getByRole('button', { name: 'Create test' }));
    expect(screen.getByLabelText('Title')).toHaveAccessibleDescription(/Enter a title/);
    expect(duration).toHaveAccessibleDescription(/whole number of minutes from 1 to 600/);
    expect(server.calls('POST /api/admin/tests')).toHaveLength(0);

    await user.type(screen.getByLabelText('Title'), ' Drive ');
    await user.type(duration, '45{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/tests/9'));
    expect(server.calls('POST /api/admin/tests')[0]!.body).toEqual({ title: 'Drive', durationMinutes: 45 });
  });

  it('counts what a deletion destroys and deletes only after confirming', async () => {
    const server = mockApi({
      'GET /api/admin/tests': { tests: [java, python] },
      'GET /api/admin/tests/:id': { test: { ...python, candidateCount: 41 } },
      'DELETE /api/admin/tests/:id': apiFailure('internal_error', 'The disk is full'),
    });
    const { user } = render();
    const openDialog = async () => {
      await user.click(await screen.findByRole('button', { name: 'Actions for Python drive' }));
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
      return screen.findByRole('alertdialog', { name: 'Delete “Python drive”?' });
    };

    let dialog = await openDialog();
    // The count of the moment, not the one from the list.
    expect(await within(dialog).findByText(/41 candidates .* 12 attempts/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('2 candidates are taking this test right now');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(server.calls('DELETE /api/admin/tests/:id')).toHaveLength(0);

    dialog = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Delete test' }));
    expect(await within(dialog).findByText('The disk is full')).toBeInTheDocument();

    server.set('DELETE /api/admin/tests/:id', { ok: true });
    server.set('GET /api/admin/tests', { tests: [java] });
    await user.click(within(dialog).getByRole('button', { name: 'Delete test' }));
    await waitFor(() => expect(titles()).toEqual(['Java basics']));
    expect(server.calls('DELETE /api/admin/tests/:id').at(-1)!.params).toEqual({ id: '2' });
  });
});
