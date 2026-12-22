import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TestDetail, TestPatch } from '../../../../../../shared/types';
import { queryKeys } from '../../../../lib/queryClient';
import { apiFailure, mockApi } from '../../../../test/mockApi';
import { renderWithProviders } from '../../../../test/render';
import { testDetail } from '../testData';
import SettingsTab from './SettingsTab';

const setup = (test: TestDetail = testDetail()) => {
  const server = mockApi({
    'GET /api/admin/tests': { tests: [] },
    'GET /api/admin/tests/:id': { test },
    'PATCH /api/admin/tests/:id': ({ body }) => ({ test: { ...test, ...(body as TestPatch) } as TestDetail }),
  });
  const view = renderWithProviders(<SettingsTab />, {
    path: '/admin/tests/:testId/settings',
    at: '/admin/tests/3/settings',
  });
  return { server, ...view };
};
const patches = (server: ReturnType<typeof setup>['server']) => server.calls('PATCH /api/admin/tests/:id');
const save = () => screen.getByRole('button', { name: 'Save changes' });

describe('saving', () => {
  it('sends only the changed fields and then has nothing left to save', async () => {
    const { user, server } = setup();
    const title = await screen.findByLabelText('Title');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    await user.clear(title);
    await user.type(title, 'Renamed');
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
    expect(patches(server).map((call) => call.body)).toEqual([{ title: 'Renamed' }]);
    expect(title).toHaveValue('Renamed');
  });

  it('shows the server’s complaint at the field that caused it', async () => {
    const { user, server } = setup();
    server.set(
      'PATCH /api/admin/tests/:id',
      apiFailure('validation_error', 'Invalid', {
        issues: [{ path: 'settings.proctoring.maxViolations', message: 'Too many for this test' }],
      }),
    );
    const limit = await screen.findByLabelText('Violation limit');
    await user.clear(limit);
    await user.type(limit, '9');
    await user.click(save());
    await waitFor(() => expect(limit).toHaveAccessibleDescription(/Too many for this test/));
    expect(limit).toHaveValue(9);
  });

  it('shows any other failure next to the save button and keeps the edits', async () => {
    const { user, server } = setup();
    server.set('PATCH /api/admin/tests/:id', apiFailure('internal_error', 'The server had a problem.'));
    await user.click(await screen.findByRole('switch', { name: 'Require fullscreen' }));
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('The server had a problem.');
    expect(screen.getByRole('switch', { name: 'Require fullscreen' })).not.toBeChecked();
  });

  it('keeps edits, and takes over other changes, when the test is refreshed in the background', async () => {
    const { user, server, queryClient } = setup();
    await user.type(await screen.findByLabelText('Title'), ' 2');
    act(() => {
      queryClient.setQueryData(queryKeys.tests.detail(3), {
        test: testDetail({ title: 'By a colleague', durationMinutes: 75 }),
      });
    });
    await waitFor(() => expect(screen.getByLabelText('Duration in minutes')).toHaveValue(75));
    expect(screen.getByLabelText('Title')).toHaveValue('Campus test 2');
    await user.click(save());
    await waitFor(() => expect(patches(server)).toHaveLength(1));
    expect(patches(server)[0]!.body).toEqual({ title: 'Campus test 2' });
  });
});

describe('leaving with unsaved changes', () => {
  it('asks, stays on request and leaves on confirmation', async () => {
    const { user, router } = setup();
    await user.type(await screen.findByLabelText('Title'), '!');
    act(() => void router.navigate('/admin'));
    await user.click(await screen.findByRole('button', { name: 'Stay on this page' }));
    expect(router.state.location.pathname).toBe('/admin/tests/3/settings');
    expect(screen.getByLabelText('Title')).toHaveValue('Campus test!');

    act(() => void router.navigate('/admin'));
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('does not ask when nothing changed', async () => {
    const { user, router } = setup();
    const title = await screen.findByLabelText('Title');
    await user.type(title, '!{Backspace}');
    act(() => void router.navigate('/admin'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('does not ask after the test was deleted', async () => {
    const { user, router, server } = setup();
    server.set('DELETE /api/admin/tests/:id', { ok: true });
    await user.type(await screen.findByLabelText('Title'), '!');
    await user.click(screen.getByRole('button', { name: 'Delete test' }));
    await user.click((await screen.findAllByRole('button', { name: 'Delete test' })).at(-1)!);
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });
});

describe('what a change does to running attempts', () => {
  const running = testDetail({
    status: 'published',
    candidateCount: 3,
    startedCount: 3,
    inProgressCount: 2,
    hasAttempts: true,
  });

  it('warns that a lower violation limit can submit candidates', async () => {
    const { user } = setup(running);
    const limit = await screen.findByLabelText('Violation limit');
    await user.clear(limit);
    await user.type(limit, '8');
    expect(screen.queryByText(/is submitted automatically\./)).toBeNull();
    await user.clear(limit);
    await user.type(limit, '2');
    expect(screen.getByText(/already has 2 violations or more/)).toBeInTheDocument();
  });

  it('says nothing about running attempts when there are none', async () => {
    setup();
    await screen.findByLabelText('Title');
    expect(screen.queryByText(/already started this test/)).toBeNull();
  });
});
