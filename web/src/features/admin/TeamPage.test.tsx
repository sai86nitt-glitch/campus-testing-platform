import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AdminUser } from '../../../../shared/types';
import { apiFailure, mockApi, TEST_ADMIN, TEST_SESSION } from '../../test/mockApi';
import { renderWithProviders } from '../../test/render';
import AccountPage from './AccountPage';
import TeamPage from './TeamPage';

const ravi: AdminUser = {
  ...TEST_ADMIN,
  id: 2,
  name: 'Ravi',
  email: 'ravi@example.com',
  role: 'admin',
  lastLoginAt: null,
};
const patch = 'PATCH /api/admin/admins/:id';

async function openMenu(user: ReturnType<typeof renderWithProviders>['user'], name: string) {
  await user.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  return within(screen.getByRole('menu'));
}

describe('TeamPage', () => {
  it('is closed to admins who are not owners', () => {
    const server = mockApi();
    renderWithProviders(<TeamPage />, { session: { ...TEST_SESSION, admin: ravi } });
    expect(screen.getByText('Only owners can manage the team')).toBeInTheDocument();
    expect(server.calls()).toHaveLength(0);
  });

  it('adds an admin and refreshes the list', async () => {
    let admins = [TEST_ADMIN];
    const server = mockApi({
      'GET /api/admin/admins': () => ({ admins }),
      'POST /api/admin/admins': () => {
        admins = [TEST_ADMIN, ravi];
        return { admin: ravi };
      },
    });
    const { user } = renderWithProviders(<TeamPage />);
    await user.click(screen.getByRole('button', { name: 'Add admin' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add admin' }));
    await user.type(dialog.getByLabelText('Name'), 'Ravi');
    await user.type(dialog.getByLabelText('Email'), 'ravi@example.com');
    await user.type(dialog.getByLabelText('Password'), 'short');
    await user.click(dialog.getByRole('button', { name: 'Add admin' }));
    expect(dialog.getByLabelText('Password')).toBeInvalid();
    expect(server.calls('POST /api/admin/admins')).toHaveLength(0);

    await user.type(dialog.getByLabelText('Password'), ' but now longer');
    await user.click(dialog.getByRole('radio', { name: 'Owner' }));
    await user.click(dialog.getByRole('button', { name: 'Add admin' }));
    expect(await screen.findByRole('cell', { name: 'ravi@example.com' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(server.calls('POST /api/admin/admins')[0]!.body).toEqual({
      name: 'Ravi',
      email: 'ravi@example.com',
      password: 'short but now longer',
      role: 'owner',
    });
  });

  it('shows a taken email at the email field', async () => {
    mockApi({
      'GET /api/admin/admins': { admins: [TEST_ADMIN] },
      'POST /api/admin/admins': apiFailure('conflict', 'An admin with this email already exists'),
    });
    const { user } = renderWithProviders(<TeamPage />);
    await user.click(screen.getByRole('button', { name: 'Add admin' }));
    await user.type(screen.getByLabelText('Name'), 'Ravi');
    await user.type(screen.getByLabelText('Email'), 'olivia@example.com');
    await user.type(screen.getByLabelText('Password'), 'long enough 1{Enter}');
    await waitFor(() =>
      expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(
        'An admin with this email already exists',
      ),
    );
  });

  it('deactivates only after confirmation and shows a refusal from the server', async () => {
    const server = mockApi({
      'GET /api/admin/admins': { admins: [TEST_ADMIN, ravi] },
      [patch]: apiFailure('conflict', 'At least one active owner is required'),
    });
    const { user } = renderWithProviders(<TeamPage />);
    await user.click((await openMenu(user, 'Ravi')).getByRole('menuitem', { name: 'Deactivate' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(server.calls(patch)).toHaveLength(0);

    await user.click((await openMenu(user, 'Ravi')).getByRole('menuitem', { name: 'Deactivate' }));
    await user.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('At least one active owner is required');
    expect(server.calls(patch)[0]).toMatchObject({ params: { id: '2' }, body: { isActive: false } });
  });

  it('sets a new password for someone else, and does not offer owners to lock themselves out', async () => {
    const server = mockApi({
      'GET /api/admin/admins': { admins: [TEST_ADMIN, ravi] },
      [patch]: { admin: ravi },
    });
    const { user } = renderWithProviders(<TeamPage />);
    const own = await openMenu(user, 'Olivia Owner');
    expect(own.getByRole('menuitem', { name: /Make admin/ })).toHaveAttribute('aria-disabled', 'true');
    expect(own.getByRole('menuitem', { name: /Deactivate/ })).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');

    await user.click((await openMenu(user, 'Ravi')).getByRole('menuitem', { name: 'Set new password' }));
    await user.type(screen.getByLabelText('New password'), 'a new password{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(server.calls(patch)[0]!.body).toEqual({ password: 'a new password' });
  });
});

describe('AccountPage', () => {
  const change = 'POST /api/admin/auth/change-password';

  it('checks the new password, then changes it and says other sessions ended', async () => {
    const server = mockApi({ [change]: { ok: true } });
    const { user } = renderWithProviders(<AccountPage />);
    await user.type(screen.getByLabelText('Current password'), 'old password');
    await user.type(screen.getByLabelText('New password'), 'new password 1');
    await user.type(screen.getByLabelText('Repeat new password'), 'new password 2{Enter}');
    expect(screen.getByLabelText('Repeat new password')).toHaveAccessibleDescription(/do not match/);
    expect(server.calls(change)).toHaveLength(0);

    await user.clear(screen.getByLabelText('Repeat new password'));
    await user.type(screen.getByLabelText('Repeat new password'), 'new password 1{Enter}');
    expect(await screen.findByText('Your other sessions have been signed out.')).toBeInTheDocument();
    expect(server.calls(change)[0]!.body).toEqual({
      currentPassword: 'old password',
      newPassword: 'new password 1',
    });
    expect(screen.getByLabelText('Current password')).toHaveValue('');
  });

  it('shows a wrong current password at its field and does not sign the user out', async () => {
    mockApi({ [change]: apiFailure('invalid_credentials', 'Your current password is incorrect') });
    const { user, queryClient } = renderWithProviders(<AccountPage />);
    await user.type(screen.getByLabelText('Current password'), 'nope');
    await user.type(screen.getByLabelText('New password'), 'new password 1');
    await user.type(screen.getByLabelText('Repeat new password'), 'new password 1{Enter}');
    await waitFor(() =>
      expect(screen.getByLabelText('Current password')).toHaveAccessibleDescription(
        'Your current password is incorrect',
      ),
    );
    expect(queryClient.getQueryData(['admin', 'session'])).toEqual(TEST_SESSION);
  });
});
