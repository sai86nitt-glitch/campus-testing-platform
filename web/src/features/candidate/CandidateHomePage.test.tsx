import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StartResponse } from '../../../../shared/types';
import { apiFailure, mockApi } from '../../test/mockApi';
import { renderWithProviders } from '../../test/render';
import type { SelfTestResult } from '../../python/runner';
import CandidateHomePage from './CandidateHomePage';
import { candidateHome, publicTest, RELAXED, stubDevice } from './fixtures';
import { recallPersonalLink, rememberPersonalLink } from './personalLink';

const python = vi.hoisted(() => ({ selfTest: vi.fn<() => Promise<SelfTestResult>>() }));
vi.mock('../../python/runner', () => ({
  getPythonRunner: () => ({
    selfTest: python.selfTest,
    subscribe: () => () => undefined,
    getLoadState: () => ({ status: 'idle' }),
  }),
}));
// The exam page belongs to another feature; loading it is not what these tests are about.
vi.mock('./preloadExam', () => ({ preloadExamPage: () => undefined }));

const GET = 'GET /api/candidate/:inviteToken';
const START = 'POST /api/candidate/:inviteToken/start';
const started = {
  attemptToken: 'token',
  exam: { serverNow: 1, startedAt: 1 },
} as unknown as StartResponse;
const open = () => renderWithProviders(<CandidateHomePage />, { path: '/c/:inviteToken', at: '/c/invite-1' });
const startButton = () => screen.findByRole('button', { name: 'Start the test' });

let browser: ReturnType<typeof stubDevice>;
beforeEach(() => {
  browser = stubDevice();
  python.selfTest.mockReset().mockResolvedValue({ ok: true, ms: 1, version: '3.12.0' });
});

describe('before the start', () => {
  it('starts only with the honour code, enters fullscreen first and opens the exam', async () => {
    const server = mockApi({
      [GET]: candidateHome(),
      [START]: () => {
        expect(browser.requestFullscreen).toHaveBeenCalledOnce();
        return started;
      },
    });
    const { user, router } = open();
    expect(await startButton()).toBeDisabled();
    await user.click(screen.getByRole('checkbox'));
    await user.click(await startButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/c/invite-1/exam'));
    expect(server.calls(START)).toHaveLength(1);
  });

  it('does not ask for fullscreen when the test does not need it', async () => {
    mockApi({ [GET]: candidateHome({ test: { proctoring: RELAXED } }), [START]: started });
    const { user, router } = open();
    await user.click(await screen.findByRole('checkbox'));
    await user.click(await startButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/c/invite-1/exam'));
    expect(browser.requestFullscreen).not.toHaveBeenCalled();
  });

  it('blocks the start while a requirement is not met, until "Check again" passes', async () => {
    browser.device.isExtended = true;
    mockApi({ [GET]: candidateHome() });
    const { user } = open();
    await user.click(await screen.findByRole('checkbox'));
    expect(await startButton()).toBeDisabled();
    expect(screen.getByText(/An extra display is connected/)).toBeInTheDocument();
    browser.device.isExtended = false;
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await startButton()).toBeEnabled();
  });

  it('checks the device once more when Start is pressed', async () => {
    const server = mockApi({ [GET]: candidateHome(), [START]: started });
    const { user } = open();
    await user.click(await screen.findByRole('checkbox'));
    browser.device.isExtended = true;
    await user.click(await startButton());
    expect(await startButton()).toBeDisabled();
    expect(server.calls(START)).toHaveLength(0);
    expect(browser.requestFullscreen).not.toHaveBeenCalled();
  });

  it('checks Python only for coding tests, and a failure does not block', async () => {
    python.selfTest.mockResolvedValue({ ok: false, reason: 'Python could not be downloaded.' });
    const counts = { ...publicTest().questionCounts, coding: 1 };
    mockApi({ [GET]: candidateHome({ test: { questionCounts: counts } }) });
    const { user } = open();
    expect(await screen.findByText(/Python could not be downloaded/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox'));
    expect(await startButton()).toBeEnabled();
  });

  it('does not load Python for a test without coding questions', async () => {
    mockApi({ [GET]: candidateHome() });
    open();
    await startButton();
    expect(python.selfTest).not.toHaveBeenCalled();
    expect(screen.queryByText('Python for the coding questions')).toBeNull();
  });

  it('shows every requirement the server found missing and leaves fullscreen', async () => {
    mockApi({
      [GET]: candidateHome(),
      [START]: apiFailure('requirements_not_met', 'One. Two.', {
        failures: [
          { id: 'desktop', message: 'Use a laptop.' },
          { id: 'single_monitor', message: 'Unplug the monitor.' },
        ],
      }),
    });
    const { user } = open();
    await user.click(await screen.findByRole('checkbox'));
    await user.click(await startButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Use a laptop.');
    expect(alert).toHaveTextContent('Unplug the monitor.');
    expect(browser.exitFullscreen).toHaveBeenCalledOnce();
    expect(await startButton()).toBeEnabled();
  });

  it('offers Resume when the attempt was created but the answer was lost', async () => {
    const server = mockApi({
      [GET]: candidateHome(),
      [START]: apiFailure('internal_error', 'The server had a problem.'),
    });
    const { user } = open();
    await user.click(await screen.findByRole('checkbox'));
    server.set(GET, candidateHome({ attemptState: 'in_progress', remainingMs: 60_000 }));
    await user.click(await startButton());
    expect(await screen.findByRole('button', { name: 'Resume the test' })).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('The server had a problem.');
  });

  it('shows the opening time instead of Start before the window', async () => {
    const startsAt = Date.now() + 3 * 3_600_000;
    mockApi({
      [GET]: candidateHome({
        test: {
          availability: { open: false, reason: 'not_started_yet' },
          startsAt,
          serverNow: Date.now(),
        },
      }),
    });
    open();
    expect(await screen.findByText(/The Start button appears here/)).toBeInTheDocument();
    expect(screen.getByText('System check')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start the test' })).toBeNull();
  });
});

describe('other states', () => {
  it('resumes a running test even when the test has been closed', async () => {
    const server = mockApi({
      [GET]: candidateHome({
        attemptState: 'in_progress',
        remainingMs: 125_000,
        test: { availability: { open: false, reason: 'closed' } },
      }),
      [START]: started,
    });
    const { user, router } = open();
    expect(await screen.findByRole('timer')).toHaveTextContent(/^02:0\d$/);
    await user.click(screen.getByRole('button', { name: 'Resume the test' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/c/invite-1/exam'));
    expect(server.calls(START)).toHaveLength(1);
  });

  it('confirms a submitted test and says why it ended', async () => {
    mockApi({
      [GET]: candidateHome({ attemptState: 'submitted', submittedAt: 1, submitReason: 'violation_limit' }),
    });
    open();
    expect(await screen.findByRole('heading', { name: 'Your test has been submitted' })).toBeInTheDocument();
    expect(screen.getByText(/limit of 5 violations was reached/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['not_published', 'This test is not open yet'],
    ['closed', 'This test is closed'],
    ['window_closed', 'The time to start this test is over'],
  ] as const)('explains %s', async (reason, title) => {
    mockApi({ [GET]: candidateHome({ test: { availability: { open: false, reason }, endsAt: 1 } }) });
    open();
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
  });

  it('lets the next person on a shared computer register', async () => {
    rememberPersonalLink('share-1', 'invite-1');
    mockApi({
      [GET]: candidateHome({ attemptState: 'submitted', submittedAt: 1, submitReason: 'candidate' }),
    });
    const { user, router } = open();
    await user.click(await screen.findByRole('button', { name: 'Register another person' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/t/share-1'));
    expect(recallPersonalLink('share-1')).toBeNull();
  });

  it('forgets a personal link that no longer exists, so the share link works again', async () => {
    rememberPersonalLink('share-1', 'invite-1');
    mockApi({ [GET]: apiFailure('not_found', 'x') });
    open();
    expect(await screen.findByRole('link', { name: 'Register for the test' })).toHaveAttribute(
      'href',
      '/t/share-1',
    );
    expect(recallPersonalLink('share-1')).toBeNull();
  });
});
