import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { QuestionImportPreview, RunResult } from '../../../../../../shared/types';
import { apiFailure, mockApi } from '../../../../test/mockApi';
import { renderWithProviders } from '../../../../test/render';
import { ImportDialog } from './ImportDialog';
import { mcq } from './testData';

const preview: QuestionImportPreview = {
  fileName: 'drive.xlsx',
  questions: [
    { source: { sheet: 'Subjective', row: 2 }, question: { type: 'subjective', body: 'Why?', marks: 5 } },
    {
      source: { sheet: 'Coding', row: 2, ref: 'C1' },
      question: {
        type: 'coding',
        title: 'Double',
        body: 'x',
        marks: 10,
        referenceSolution: 'print(1)',
        testCases: [{ input: '2', expectedOutput: '', isSample: true }],
      },
      missingExpectedOutputs: [0],
    },
  ],
  issues: [{ level: 'error', sheet: 'MCQ', row: 7, column: 'Marks', message: '"two" is not a number' }],
  counts: { mcq: 0, subjective: 1, coding: 1, total: 2 },
  errorCount: 1,
  warningCount: 0,
};

const ok: RunResult = {
  status: 'ok',
  exitCode: 0,
  stdout: '4\n',
  stderr: '',
  timeMs: 1,
  outputTruncated: false,
};

async function setup(existing = 3) {
  const onImported = vi.fn();
  const onClose = vi.fn();
  const server = mockApi({
    'POST /api/admin/tests/:id/questions/import/preview': preview,
    'POST /api/admin/tests/:id/questions/bulk': { created: 2, questions: [mcq(1)] },
    'POST /api/admin/python/run': { results: [ok] },
  });
  const { user } = renderWithProviders(
    <ImportDialog
      testId={3}
      existing={existing}
      published={false}
      onImported={onImported}
      onClose={onClose}
    />,
  );
  await user.upload(screen.getByLabelText(/Choose a file or drop it here/), new File(['x'], 'drive.xlsx'));
  await screen.findByRole('region', { name: 'Questions to import' });
  const bulk = () => server.calls('POST /api/admin/tests/:id/questions/bulk').map((c) => c.body);
  return { user, server, onImported, onClose, bulk };
}

describe('ImportDialog', () => {
  it('shows each problem with its place and says that the row is skipped', async () => {
    await setup();
    const row = within(screen.getByRole('region', { name: 'Problems and notes' })).getAllByRole('row')[1]!;
    expect(row).toHaveTextContent(/Error\s*MCQ\s*7\s*Marks\s*"two" is not a number/);
    expect(screen.getByRole('alert')).toHaveTextContent('will be skipped');
  });

  it('leaves out a question without expected outputs and lists it at the end', async () => {
    const { user, bulk, onImported } = await setup();
    await user.click(screen.getByRole('button', { name: 'Import 1 question' }));
    expect(await screen.findByText('Import finished')).toBeInTheDocument();
    expect(bulk()).toEqual([{ mode: 'append', questions: [preview.questions[0]!.question] }]);
    const skipped = screen.getByRole('region', { name: 'Skipped rows' });
    expect(skipped).toHaveTextContent('MCQ, row 7');
    expect(skipped).toHaveTextContent('test case 1 has no expected output');
    expect(onImported).toHaveBeenCalledWith([mcq(1)]);
  });

  it('imports generated outputs', async () => {
    const { user, bulk } = await setup();
    await user.click(screen.getByRole('button', { name: 'Generate missing outputs' }));
    await user.click(await screen.findByRole('button', { name: 'Import 2 questions' }));
    await screen.findByText('Import finished');
    expect(bulk()[0]).toMatchObject({ questions: [{}, { testCases: [{ expectedOutput: '4' }] }] });
  });

  it('replaces only after a second confirmation', async () => {
    const { user, bulk } = await setup();
    await user.click(screen.getByLabelText('Replace all questions'));
    await user.click(screen.getByRole('button', { name: 'Import 1 question' }));
    const question = screen.getByRole('alertdialog');
    expect(question).toHaveTextContent('Replace all 3 questions of this test?');
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(bulk()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Import 1 question' }));
    await user.click(screen.getByRole('button', { name: 'Replace questions' }));
    await waitFor(() => expect(bulk()).toMatchObject([{ mode: 'replace' }]));
  });

  it('names the row of the file when the server refuses a question', async () => {
    const { user, server } = await setup();
    server.set(
      'POST /api/admin/tests/:id/questions/bulk',
      apiFailure('validation_error', 'Invalid', {
        issues: [{ path: 'questions.0.body', message: 'Too long' }],
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Import 1 question' }));
    expect(await screen.findByText('Subjective, row 2 (“Why?”): Too long')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 1 question' })).toBeEnabled();
  });

  it('asks before it throws away a preview', async () => {
    const { user, onClose } = await setup();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Back to the import' }));
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getAllByRole('button', { name: 'Close' }).at(-1)!,
    );
    expect(onClose).toHaveBeenCalled();
  });
});
