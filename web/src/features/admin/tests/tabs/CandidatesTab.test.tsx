import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CandidateImportPreview, ResultRow } from '../../../../../../shared/types';
import { apiFailure, mockApi } from '../../../../test/mockApi';
import { renderWithProviders } from '../../../../test/render';
import { attempt, candidate, results, testDetail } from '../testData';
import CandidatesTab from './CandidatesTab';

const asha: ResultRow = {
  candidate: candidate(1, { name: 'Asha Rao', email: 'asha@example.edu', college: 'NIT Trichy' }),
  attempt: null,
};
const bala: ResultRow = {
  candidate: candidate(2, { name: 'Bala Iyer', email: 'bala@example.edu', rollNumber: '21CSE9' }),
  attempt: attempt('submitted'),
};
const chen: ResultRow = {
  candidate: candidate(3, { name: 'Chen Li', email: 'a.chen@example.edu' }),
  attempt: attempt('in_progress'),
};

const setup = (rows: ResultRow[] = [bala, asha, chen]) => {
  const server = mockApi({
    'GET /api/admin/tests': { tests: [] },
    'GET /api/admin/tests/:id': { test: testDetail() },
    'GET /api/admin/tests/:id/results': results(rows),
  });
  const view = renderWithProviders(<CandidatesTab />, {
    path: '/admin/tests/:testId/candidates',
    at: '/admin/tests/3/candidates',
  });
  return { server, ...view };
};
const names = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0]!.textContent);

describe('table', () => {
  it('sorts by name and by any other column', async () => {
    const { user } = setup();
    await screen.findByRole('table');
    expect(names()).toEqual(['Asha Rao', 'Bala Iyer', 'Chen Li']);
    await user.click(screen.getByRole('button', { name: 'Email' }));
    expect(names()).toEqual(['Chen Li', 'Asha Rao', 'Bala Iyer']);
    await user.click(screen.getByRole('button', { name: 'Status' }));
    expect(names()).toEqual(['Asha Rao', 'Chen Li', 'Bala Iyer']);
  });

  it('searches every text column and filters by status', async () => {
    const { user } = setup();
    const search = await screen.findByLabelText('Search candidates');
    await user.type(search, '21cse');
    await waitFor(() => expect(names()).toEqual(['Bala Iyer']));
    await user.clear(search);
    await user.type(search, 'trichy');
    await waitFor(() => expect(names()).toEqual(['Asha Rao']));
    await user.clear(search);
    await user.selectOptions(screen.getByLabelText('Status'), 'in_progress');
    await waitFor(() => expect(names()).toEqual(['Chen Li']));
  });
});

describe('deleting', () => {
  const askToDelete = async (user: ReturnType<typeof setup>['user'], name: string) => {
    await user.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
    await user.click(screen.getByRole('menuitem', { name: /^Delete/ }));
  };

  it('explains the reset step for a candidate with an attempt and sends nothing', async () => {
    const { user, server } = setup();
    await askToDelete(user, 'Bala Iyer');
    const dialog = await screen.findByRole('dialog', { name: 'Bala Iyer cannot be deleted yet' });
    expect(dialog).toHaveTextContent('Reset attempt');
    expect(within(dialog).getByRole('link', { name: 'Go to Results' })).toHaveAttribute(
      'href',
      '/admin/tests/3/results',
    );
    expect(server.calls('DELETE /api/admin/candidates/:id')).toHaveLength(0);
  });

  it('gives the same explanation when the candidate started a moment ago', async () => {
    const { user, server } = setup();
    server.set('DELETE /api/admin/candidates/:id', apiFailure('has_attempt', 'Has an attempt'));
    await askToDelete(user, 'Asha Rao');
    await user.click(await screen.findByRole('button', { name: 'Delete candidate' }));
    expect(await screen.findByRole('dialog', { name: 'Asha Rao cannot be deleted yet' })).toBeInTheDocument();
  });
});

describe('adding one candidate', () => {
  it('shows a taken email at the field, then hands over the personal link', async () => {
    const { user, server } = setup();
    server.set('POST /api/admin/tests/:id/candidates', apiFailure('conflict', 'This email exists already.'));
    await user.click(await screen.findByRole('button', { name: 'Add candidate' }));
    const submit = () =>
      user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add candidate' }));

    await submit();
    expect(screen.getByLabelText('Name')).toHaveAccessibleDescription(/Enter a name/);
    expect(server.calls('POST /api/admin/tests/:id/candidates')).toHaveLength(0);

    await user.type(screen.getByLabelText('Name'), 'Dev Patel');
    await user.type(screen.getByLabelText('Email'), 'dev@example.edu');
    await submit();
    await waitFor(() =>
      expect(screen.getByLabelText('Email')).toHaveAccessibleDescription(/This email exists already/),
    );

    const dev = candidate(4, { name: 'Dev Patel' });
    server.set('POST /api/admin/tests/:id/candidates', { candidate: dev });
    await submit();
    expect(await screen.findByLabelText('Personal link')).toHaveValue(dev.inviteUrl);
  });
});

describe('bulk upload', () => {
  const file = new File(['x'], 'list.csv', { type: 'text/csv' });
  const known = { name: 'Asha Rao', email: 'asha@example.edu' };
  const fresh = { name: 'New Person', email: 'new@example.edu' };
  const preview = (people: (typeof known)[]): CandidateImportPreview => ({
    fileName: 'list.csv',
    candidates: people.map((person, i) => ({ source: { row: i + 2 }, candidate: person })),
    issues: [{ level: 'error', sheet: 'CSV', row: 9, column: 'Email', message: '"x" is not a valid email.' }],
    errorCount: 1,
    warningCount: 0,
  });

  it('saves nothing before the confirmation and reports the numbers of the API', async () => {
    const { user, server } = setup();
    server.set('POST /api/admin/tests/:id/candidates/import/preview', preview([known, fresh]));
    server.set('POST /api/admin/tests/:id/candidates/bulk', { created: 1, skippedExisting: 1 });
    await user.click(await screen.findByRole('button', { name: 'Bulk upload' }));
    await user.upload(screen.getByLabelText(/Choose a file/), file);

    const add = await screen.findByRole('button', { name: 'Add 1 candidate' });
    expect(server.calls('POST /api/admin/tests/:id/candidates/bulk')).toHaveLength(0);
    await user.click(screen.getByRole('tab', { name: /Errors and warnings/ }));
    expect(screen.getByText('"x" is not a valid email.')).toBeInTheDocument();

    await user.click(add);
    const done = await screen.findByRole('dialog', { name: '1 candidate added' });
    expect(done).toHaveTextContent('1 candidate skipped');
    expect(done).toHaveTextContent('1 row left out');
    expect(server.calls('POST /api/admin/tests/:id/candidates/bulk')[0]!.body).toEqual({
      candidates: [known, fresh],
    });
  });

  it('offers nothing to confirm when everyone is registered already', async () => {
    const { user, server } = setup();
    server.set('POST /api/admin/tests/:id/candidates/import/preview', preview([known]));
    await user.click(await screen.findByRole('button', { name: 'Bulk upload' }));
    await user.upload(screen.getByLabelText(/Choose a file/), file);
    expect(await screen.findByText(/There is nobody new to add/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add \d/ })).toBeNull();
  });

  it('keeps the list when adding fails, so it can be tried again', async () => {
    const { user, server } = setup();
    server.set('POST /api/admin/tests/:id/candidates/import/preview', preview([fresh]));
    server.set('POST /api/admin/tests/:id/candidates/bulk', apiFailure('internal_error', 'It broke.'));
    await user.click(await screen.findByRole('button', { name: 'Bulk upload' }));
    await user.upload(screen.getByLabelText(/Choose a file/), file);
    await user.click(await screen.findByRole('button', { name: 'Add 1 candidate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('It broke. It is safe to try again');
    expect(screen.getByRole('button', { name: 'Add 1 candidate' })).toBeEnabled();
  });
});
