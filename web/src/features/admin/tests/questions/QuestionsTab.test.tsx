import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Question, QuestionInput, TestDetail } from '../../../../../../shared/types';
import { apiFailure, mockApi } from '../../../../test/mockApi';
import { renderWithProviders } from '../../../../test/render';
import QuestionsTab from '../tabs/QuestionsTab';
import { coding, mcq, results, subjective, testDetail } from './testData';

function setup(questions: Question[], test: Partial<TestDetail> = {}) {
  let stored = questions;
  const server = mockApi({
    'GET /api/admin/tests/:id': () => ({ test: testDetail(stored, test) }),
    'GET /api/admin/tests/:id/questions': () => ({ questions: stored }),
    'POST /api/admin/tests/:id/questions/reorder': ({ body }) => {
      const { orderedIds } = body as { orderedIds: number[] };
      stored = orderedIds.map((id) => stored.find((q) => q.id === id)!);
      return { questions: stored };
    },
    'DELETE /api/admin/questions/:id': ({ params }) => {
      stored = stored.filter((q) => q.id !== Number(params.id));
      return { ok: true };
    },
    'PUT /api/admin/questions/:id': ({ params }) => ({
      question: stored.find((q) => q.id === Number(params.id))!,
    }),
    'POST /api/admin/tests/:id/questions': ({ body }) => {
      const input = body as QuestionInput;
      const question = mcq(90, { body: input.body, section: input.section, position: stored.length });
      stored = [...stored, question];
      return { question };
    },
  });
  const view = () =>
    renderWithProviders(<QuestionsTab />, {
      path: '/admin/tests/:testId/questions',
      at: '/admin/tests/3/questions',
    });
  return { server, view, ...view() };
}

const reorders = (server: ReturnType<typeof mockApi>) =>
  server
    .calls('POST /api/admin/tests/:id/questions/reorder')
    .map((call) => (call.body as { orderedIds: number[] }).orderedIds);

describe('the list', () => {
  it('explains a failed load and tries again', async () => {
    const server = mockApi({
      'GET /api/admin/tests/:id': { test: testDetail([]) },
      'GET /api/admin/tests/:id/questions': apiFailure(
        'internal_error',
        'Something went wrong on the server',
      ),
    });
    const { user } = renderWithProviders(<QuestionsTab />, {
      path: '/admin/tests/:testId/questions',
      at: '/admin/tests/3/questions',
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the questions');
    server.set('GET /api/admin/tests/:id/questions', { questions: [mcq(1)] });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Question number 1')).toBeInTheDocument();
  });

  it('moves with the keyboard, keeps the focus and sends one order per step', async () => {
    const { user, server } = setup([mcq(1), mcq(2), mcq(3)]);
    const down = await screen.findByRole('button', { name: 'Move question 1 down' });
    down.focus();
    await user.keyboard('{Enter}{Enter}');
    await waitFor(() =>
      expect(reorders(server)).toEqual([
        [2, 1, 3],
        [2, 3, 1],
      ]),
    );
    // Question 1 is last now: "down" is disabled, so the focus is on "up" of the same question.
    expect(screen.getByRole('button', { name: 'Move question 3 up' })).toHaveFocus();
    expect(screen.getByText('Question 2 is now question 3 of 3.')).toBeInTheDocument();
  });

  it('returns to the saved order when the server refuses the new one', async () => {
    const { user, server } = setup([mcq(1), mcq(2)]);
    server.set(
      'POST /api/admin/tests/:id/questions/reorder',
      apiFailure('bad_request', 'Reload the questions'),
    );
    await user.click(await screen.findByRole('button', { name: 'Move question 1 down' }));
    expect(await screen.findByText('Could not save the new order')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Question 1:/ })).toHaveTextContent('Question number 1'),
    );
  });

  it('deletes only after the confirmation, which says what is lost', async () => {
    const { user, server } = setup([mcq(1), coding(2)]);
    await user.click(await screen.findByRole('button', { name: 'Delete question 2' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      '“Double it” will be deleted with its 2 test cases, starter code and reference solution. This cannot be undone.',
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(server.calls('DELETE /api/admin/questions/:id')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Delete question 2' }));
    await user.click(screen.getByRole('button', { name: 'Delete question' }));
    await waitFor(() => expect(screen.queryByText('Double it', { selector: 'button *' })).toBeNull());
    expect(server.calls('DELETE /api/admin/questions/:id')[0]!.params.id).toBe('2');
  });

  it('shows the rendered question with the correct option on demand', async () => {
    const { user } = setup([mcq(1)]);
    await user.click(await screen.findByRole('button', { name: /^Question 1:/ }));
    const options = within(screen.getByRole('list', { name: 'Options' })).getAllByRole('listitem');
    expect(options.map((o) => o.textContent)).toEqual(['ARed', 'BGreenCorrect', 'CBlue']);
  });
});

describe('with attempts', () => {
  const locked = { hasAttempts: true, startedCount: 2, submittedCount: 1, status: 'published' as const };

  it('disables what the server blocks and says why', async () => {
    const { user } = setup([mcq(1)], locked);
    const add = await screen.findByRole('button', { name: 'Add question' });
    for (const button of [
      add,
      screen.getByRole('button', { name: 'Import from Excel' }),
      screen.getByRole('button', { name: 'Delete question 1' }),
    ]) {
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(/2 candidates have started this test/);
    }
    await user.click(screen.getByRole('button', { name: 'Edit question 1' }));
    expect(screen.getByLabelText('Type')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove option A' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add option' })).toBeNull();
  });

  it('offers a re-grade after the answer key changed, also after a remount, and reports the outcome', async () => {
    const { user, server, unmount, view } = setup([mcq(1), mcq(2)], locked);
    await user.click(await screen.findByRole('button', { name: 'Edit question 2' }));
    await user.click(screen.getByLabelText('Option A is correct'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/You changed how question 2 is scored/)).toBeInTheDocument();
    unmount();
    const again = view();
    await screen.findByText(/You changed how question 2 is scored/);

    let score = 4;
    server.set('GET /api/admin/tests/:id/results', () => results([{ id: 1, score }]));
    server.set('POST /api/admin/tests/:id/regrade', () => {
      score = 6;
      return { rescoredMcqAnswers: 2, queuedCodingAnswers: 0 };
    });
    await again.user.click(screen.getByRole('button', { name: 'Re-grade' }));
    expect(await screen.findByText(/1 of 1 candidate has a higher score/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View results' })).toHaveAttribute(
      'href',
      '/admin/tests/3/results',
    );
    expect(screen.queryByText(/You changed how/)).toBeNull();
  });

  it('does not ask for a re-grade after a change of wording', async () => {
    const { user } = setup([mcq(1)], locked);
    await user.click(await screen.findByRole('button', { name: 'Edit question 1' }));
    await user.type(screen.getByLabelText('Question'), ' (corrected)');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Question saved')).toBeInTheDocument();
    expect(screen.queryByText(/Scores do not include/)).toBeNull();
  });
});

describe('the editor', () => {
  it('shows problems at their fields without calling the server, then adds to the section', async () => {
    const { user, server } = setup([mcq(1, { section: 'A' }), mcq(2, { section: 'B' })]);
    await user.click(await screen.findByRole('button', { name: 'Add question' }));
    await user.click(screen.getByRole('menuitem', { name: /Multiple choice/ }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Add question' }));
    expect(screen.getByLabelText('Question')).toHaveAccessibleDescription(/Enter the question/);
    expect(screen.getByText('6 fields need your attention.')).toBeInTheDocument();
    expect(server.calls('POST /api/admin/tests/:id/questions')).toHaveLength(0);

    await user.type(screen.getByLabelText('Question'), 'New one');
    await user.type(screen.getByLabelText('Section'), 'A');
    for (const letter of ['D', 'C']) {
      await user.click(screen.getByRole('button', { name: `Remove option ${letter}` }));
    }
    await user.type(screen.getByLabelText('Option A'), 'Yes');
    await user.type(screen.getByLabelText('Option B'), 'No');
    expect(screen.getByRole('button', { name: 'Remove option B' })).toBeDisabled();
    await user.click(screen.getByLabelText('Option A is correct'));
    expect(screen.getByText('One correct answer: A')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Add question' }));

    await waitFor(() => expect(reorders(server)).toEqual([[1, 90, 2]]));
    expect(server.calls('POST /api/admin/tests/:id/questions')[0]!.body).toMatchObject({
      type: 'mcq',
      section: 'A',
      options: [{ text: 'Yes' }, { text: 'No' }],
      correctOptionIndexes: [0],
      multiSelect: false,
    });
  });

  it('puts server issues next to the field and others at the top', async () => {
    const { user, server } = setup([mcq(1)]);
    server.set(
      'PUT /api/admin/questions/:id',
      apiFailure('validation_error', 'Invalid', {
        issues: [
          { path: 'options.1.text', message: 'Not allowed here' },
          { path: 'somethingElse', message: 'Is odd' },
        ],
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Edit question 1' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Option B')).toHaveAccessibleDescription('Not allowed here'),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Is odd');
  });

  it('asks before discarding changes, but not when nothing changed', async () => {
    const { user } = setup([subjective(1)]);
    await user.click(await screen.findByRole('button', { name: 'Edit question 1' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Edit question 1' }));
    await user.type(screen.getByLabelText('Question'), '!');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByLabelText('Question')).toHaveValue('Explain recursion!');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('A question was not saved')).toBeNull();
  });

  it('offers what was typed again after the page went away without asking', async () => {
    const { user, unmount, view } = setup([subjective(1)]);
    await user.click(await screen.findByRole('button', { name: 'Edit question 1' }));
    await user.type(screen.getByLabelText('Question'), ' in Python');
    unmount();
    const again = view();
    await again.user.click(await screen.findByRole('button', { name: 'Continue editing' }));
    expect(screen.getByLabelText('Question')).toHaveValue('Explain recursion in Python');
  });

  it('runs the reference solution and overwrites typed outputs only after asking', async () => {
    const { user, server } = setup([
      coding(1, {
        testCases: [
          { id: 1, input: '2', expectedOutput: '', isSample: true, weight: 1 },
          { id: 2, input: '5', expectedOutput: '11', isSample: false, weight: 1 },
          { id: 3, input: '7', expectedOutput: '14', isSample: false, weight: 1 },
        ],
      }),
    ]);
    server.set('POST /api/admin/python/run', ({ body }) => ({
      results: (body as { inputs: string[] }).inputs.map((input) => ({
        status: 'ok',
        exitCode: 0,
        stdout: `${Number(input) * 2}\n`,
        stderr: '',
        timeMs: 3,
        outputTruncated: false,
      })),
    }));
    await user.click(await screen.findByRole('button', { name: 'Edit question 1' }));
    await user.click(screen.getByRole('button', { name: 'Run reference solution' }));
    expect(await screen.findByText('The reference solution passes 1 of 3 test cases')).toBeInTheDocument();
    const expected = (n: number) =>
      within(screen.getByRole('listitem', { name: `Test case ${n}` })).getByLabelText('Expected output');

    await user.click(screen.getByRole('button', { name: 'Fill in 1 missing output' }));
    expect(expected(1)).toHaveValue('4');
    expect(expected(2)).toHaveValue('11');

    await user.click(screen.getByRole('button', { name: /Overwrite 1 different output/ }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(expected(2)).toHaveValue('11');
    await user.click(screen.getByRole('button', { name: /Overwrite 1 different output/ }));
    await user.click(screen.getByRole('button', { name: 'Overwrite it' }));
    expect(expected(2)).toHaveValue('10');
    expect(screen.getByText('The reference solution passes all 3 test cases')).toBeInTheDocument();
  });
});
