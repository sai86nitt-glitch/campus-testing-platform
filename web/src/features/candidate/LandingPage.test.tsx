import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { apiFailure, mockApi } from '../../test/mockApi';
import { renderWithProviders } from '../../test/render';
import { publicTest, stubDevice } from './fixtures';
import LandingPage from './LandingPage';
import { recallPersonalLink, rememberPersonalLink } from './personalLink';

const GET = 'GET /api/public/tests/:shareToken';
const REGISTER = 'POST /api/public/tests/:shareToken/register';
const open = () => renderWithProviders(<LandingPage />, { path: '/t/:shareToken', at: '/t/share-1' });

beforeEach(() => void stubDevice());

describe('LandingPage', () => {
  it('registers, remembers the personal link and goes there', async () => {
    const server = mockApi({ [GET]: { test: publicTest() }, [REGISTER]: { inviteToken: 'invite-1' } });
    const { user, router } = open();
    await user.type(await screen.findByLabelText('Full name'), 'Asha Verma');
    await user.type(screen.getByLabelText('Email'), 'asha@example.com');
    await user.click(screen.getByRole('button', { name: 'Register' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/c/invite-1'));
    expect(router.state.location.state).toEqual({ justRegistered: true });
    expect(recallPersonalLink('share-1')).toBe('invite-1');
    expect(server.calls(REGISTER)[0]!.body).toEqual({ name: 'Asha Verma', email: 'asha@example.com' });
  });

  it('goes straight to the remembered personal link without asking the server', async () => {
    rememberPersonalLink('share-1', 'invite-1');
    const server = mockApi({ [GET]: { test: publicTest() } });
    const { router } = open();
    await waitFor(() => expect(router.state.location.pathname).toBe('/c/invite-1'));
    expect(server.calls(GET)).toHaveLength(0);
  });

  it('checks the form before sending and focuses the first problem', async () => {
    const server = mockApi({ [GET]: { test: publicTest({ accessCodeRequired: true }) } });
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Register' }));
    expect(screen.getByLabelText('Access code')).toHaveAccessibleDescription(/Enter the access code/);
    await waitFor(() => expect(screen.getByLabelText('Full name')).toHaveFocus());
    expect(server.calls(REGISTER)).toHaveLength(0);
  });

  it('shows a field that became required after the page was loaded, with its error', async () => {
    const server = mockApi({
      [GET]: { test: publicTest() },
      [REGISTER]: apiFailure('validation_error', 'college: College is required', {
        issues: [{ path: 'college', message: 'College is required' }],
      }),
    });
    const { user } = open();
    await user.type(await screen.findByLabelText('Full name'), 'Asha');
    await user.type(screen.getByLabelText('Email'), 'asha@example.com');
    server.set(GET, {
      test: publicTest({ candidateFields: { ...publicTest().candidateFields, college: 'required' } }),
    });
    await user.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByLabelText('College')).toHaveAccessibleDescription(/College is required/);
    expect(screen.getByLabelText('Full name')).toHaveValue('Asha');
  });

  it('allows registration before the test opens', async () => {
    mockApi({
      [GET]: {
        test: publicTest({
          availability: { open: false, reason: 'not_started_yet' },
          startsAt: Date.now() + 86_400_000,
        }),
      },
    });
    open();
    expect(await screen.findByText(/This test opens on/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Register' })).toBeInTheDocument();
  });

  it.each([
    ['This test is by invitation only', publicTest({ accessMode: 'invite' })],
    ['This test is not open yet', publicTest({ availability: { open: false, reason: 'not_published' } })],
    ['This test is closed', publicTest({ availability: { open: false, reason: 'closed' } })],
    [
      'This test is closed',
      publicTest({ availability: { open: false, reason: 'window_closed' }, endsAt: 1 }),
    ],
  ])('shows "%s" instead of the form', async (title, test) => {
    mockApi({ [GET]: { test } });
    open();
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Register' })).toBeNull();
  });

  it('explains a link that does not exist', async () => {
    mockApi({ [GET]: apiFailure('not_found', 'x') });
    open();
    expect(await screen.findByRole('heading', { name: 'This test link does not work' })).toBeInTheDocument();
  });
});
