import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiFailure, mockApi } from '../../../test/mockApi';
import { renderWithProviders } from '../../../test/render';
import OverviewTab from './tabs/OverviewTab';
import { testDetail } from './testData';
import TestWorkspace from './TestWorkspace';

const at = '/admin/tests/3';
const path = '/admin/tests/:testId';

describe('TestWorkspace', () => {
  it('publishes after confirming and shows the new status', async () => {
    const server = mockApi({
      'GET /api/admin/tests/:id': { test: testDetail() },
      'POST /api/admin/tests/:id/status': { test: testDetail({ status: 'published' }) },
    });
    const { user } = renderWithProviders(<TestWorkspace />, { path, at });
    await user.click(await screen.findByRole('button', { name: 'Publish test' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(server.calls('POST /api/admin/tests/:id/status')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Publish test' }));
    expect(await screen.findByRole('button', { name: 'Close test' })).toBeInTheDocument();
    expect(server.calls('POST /api/admin/tests/:id/status')[0]!.body).toEqual({ status: 'published' });
  });

  it('lists what is missing instead of asking, when the test cannot be published', async () => {
    const server = mockApi({
      'GET /api/admin/tests/:id': { test: testDetail({ publishBlockers: ['Add at least one question.'] }) },
    });
    const { user } = renderWithProviders(<TestWorkspace />, { path, at });
    await user.click(await screen.findByRole('button', { name: 'Publish test' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Add at least one question.');
    expect(within(dialog).getByRole('link', { name: 'Fix in Questions' })).toHaveAttribute(
      'href',
      '/admin/tests/3/questions',
    );
    expect(within(dialog).queryByRole('button', { name: 'Publish test' })).toBeNull();
    expect(server.calls('POST /api/admin/tests/:id/status')).toHaveLength(0);
  });

  it('shows the blockers the API reports when the page did not know them yet', async () => {
    mockApi({
      'GET /api/admin/tests/:id': { test: testDetail() },
      'POST /api/admin/tests/:id/status': apiFailure('not_publishable', 'Cannot be published', {
        blockers: ['Question 2 has no test cases.'],
      }),
    });
    const { user } = renderWithProviders(<TestWorkspace />, { path, at });
    await user.click(await screen.findByRole('button', { name: 'Publish test' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Publish test' }),
    );
    expect(await screen.findByText('Question 2 has no test cases.')).toBeInTheDocument();
  });

  it.each(['/admin/tests/3', '/admin/tests/abc'])('shows a not-found page for %s', async (address) => {
    mockApi({ 'GET /api/admin/tests/:id': apiFailure('not_found', 'Test not found') });
    renderWithProviders(<TestWorkspace />, { path, at: address });
    expect(await screen.findByRole('heading', { name: 'Test not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to tests' })).toHaveAttribute('href', '/admin');
  });
});

describe('OverviewTab', () => {
  const show = (overrides: Parameters<typeof testDetail>[0]) => {
    mockApi({ 'GET /api/admin/tests/:id': { test: testDetail(overrides) } });
    return renderWithProviders(<OverviewTab />, { path, at });
  };

  it('offers the way back to draft only while nobody has started', async () => {
    show({ status: 'published' });
    expect(await screen.findByRole('button', { name: 'Move back to draft' })).toBeInTheDocument();
  });

  it('does not offer it once there are attempts', async () => {
    show({ status: 'published', candidateCount: 1, startedCount: 1, hasAttempts: true });
    await screen.findByText('Candidates can start now');
    expect(screen.queryByRole('button', { name: 'Move back to draft' })).toBeNull();
  });

  it('gives the share link and code for an open test', async () => {
    show({ accessCode: 'TIGER' });
    expect(await screen.findByLabelText('Share link')).toHaveValue('https://tests.example.com/t/share');
    expect(screen.getByLabelText('Access code')).toHaveValue('TIGER');
  });

  it('hides the share link, which registers nobody, for an invite-only test', async () => {
    show({ accessMode: 'invite', accessCode: 'TIGER' });
    expect(await screen.findByText(/only people you add can take the test/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Share link')).toBeNull();
    expect(screen.queryByLabelText('Access code')).toBeNull();
  });
});
