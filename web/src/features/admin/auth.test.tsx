import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiFailure, mockApi, TEST_ADMIN, TEST_SESSION } from '../../test/mockApi';
import { renderApp, renderWithProviders } from '../../test/render';
import LoginPage from './LoginPage';

const app = { appName: 'Test Console', version: '1' };
const login = 'POST /api/admin/auth/login';
const me = 'GET /api/admin/auth/me';

async function fillAndSubmit(user: ReturnType<typeof renderApp>['user'], email: string, password: string) {
  await user.type(await screen.findByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('LoginPage', () => {
  it('signs in and continues to the page named in ?next', async () => {
    const server = mockApi({
      'GET /api/public/app': app,
      [login]: { admin: TEST_ADMIN },
      [me]: TEST_SESSION,
    });
    const { user, router } = renderApp('/admin/login?next=%2Fadmin%2Faccount');
    await fillAndSubmit(user, 'olivia@example.com', 'correct horse');
    expect(await screen.findByRole('heading', { name: 'Account' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/account');
    expect(server.calls(login)[0]!.body).toEqual({ email: 'olivia@example.com', password: 'correct horse' });
    // The console frame knows who signed in and offers owners the team page.
    expect(screen.getByRole('link', { name: 'Team' })).toBeInTheDocument();
  });

  it('shows a wrong password as one message and stays', async () => {
    mockApi({
      'GET /api/public/app': app,
      [login]: apiFailure('invalid_credentials', 'Incorrect email or password'),
    });
    const { user, router } = renderWithProviders(<LoginPage />, {
      path: '/admin/login',
      at: '/admin/login',
      session: null,
    });
    await fillAndSubmit(user, 'olivia@example.com', 'wrong');
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password');
    expect(router.state.location.pathname).toBe('/admin/login');
    expect(screen.getByLabelText('Password')).toHaveValue('wrong');
  });

  it('says how long to wait when rate limited', async () => {
    mockApi({
      'GET /api/public/app': app,
      [login]: apiFailure('rate_limited', 'Too many', undefined, { 'Retry-After': '610' }),
    });
    const { user } = renderApp('/admin/login');
    await fillAndSubmit(user, 'olivia@example.com', 'x');
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 11 minutes');
  });

  it('checks the fields before calling the server and focuses the first problem', async () => {
    const server = mockApi({ 'GET /api/public/app': app });
    const { user } = renderApp('/admin/login');
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    const email = screen.getByLabelText('Email');
    expect(email).toBeInvalid();
    expect(email).toHaveAccessibleDescription('Enter your email address');
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription('Enter your password');
    await waitFor(() => expect(email).toHaveFocus());

    await user.type(email, 'not-an-email');
    await user.type(screen.getByLabelText('Password'), 'x{Enter}');
    expect(email).toHaveAccessibleDescription('Enter a valid email address');
    expect(server.calls(login)).toHaveLength(0);
  });
});

describe('session', () => {
  it('sends signed-out visitors to the sign-in page and remembers where they were going', async () => {
    mockApi({ 'GET /api/public/app': app, [me]: apiFailure('unauthenticated', 'Please sign in') });
    const { router } = renderApp('/admin/tests/3/results?status=submitted');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get('next')).toBe(
      '/admin/tests/3/results?status=submitted',
    );
  });

  it('does the same when a later request finds the session expired', async () => {
    const server = mockApi({
      'GET /api/public/app': app,
      [me]: TEST_SESSION,
      'GET /api/admin/admins': { admins: [TEST_ADMIN] },
    });
    const { user, router } = renderApp('/admin/team');
    await screen.findByRole('cell', { name: TEST_ADMIN.email });
    server.set('POST /api/admin/admins', apiFailure('unauthenticated', 'Please sign in'));
    await user.click(screen.getByRole('button', { name: 'Add admin' }));
    await user.type(screen.getByLabelText('Name'), 'Ravi');
    await user.type(screen.getByLabelText('Email'), 'ravi@example.com');
    await user.type(screen.getByLabelText('Password'), 'long enough 1{Enter}');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('?next=%2Fadmin%2Fteam');
  });

  it('offers a retry when the server cannot be reached, instead of asking to sign in', async () => {
    const server = mockApi({ [me]: apiFailure('internal_error', 'Something went wrong on the server') });
    const { user } = renderApp('/admin/account');
    expect(await screen.findByText('Could not open the console')).toBeInTheDocument();
    server.set(me, TEST_SESSION);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Account' })).toBeInTheDocument();
  });

  it('signs out without a ?next', async () => {
    const server = mockApi({
      'GET /api/public/app': app,
      [me]: TEST_SESSION,
      'POST /api/admin/auth/logout': { ok: true },
    });
    const { user, router, queryClient } = renderApp('/admin/account');
    await user.click(await screen.findByRole('button', { name: /Olivia Owner/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location).toMatchObject({ pathname: '/admin/login', search: '' });
    expect(server.calls('POST /api/admin/auth/logout')).toHaveLength(1);
    await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: ['admin'] })).toHaveLength(0));
  });
});
