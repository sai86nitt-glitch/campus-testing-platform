import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../../python/editorTestSetup';
import { fakeRunner } from '../../../python/fakeRuntime';
import { getPythonRunner, type BrowserPythonRunner } from '../../../python/runner';
import { renderWithProviders } from '../../../test/render';
import PythonCheckPage from './PythonCheckPage';

vi.mock('../../../python/runner', async (original) => ({
  ...(await original<typeof import('../../../python/runner')>()),
  getPythonRunner: vi.fn(),
}));

const use = (runner: BrowserPythonRunner) => vi.mocked(getPythonRunner).mockReturnValue(runner);

describe('PythonCheckPage', () => {
  beforeEach(() => vi.mocked(getPythonRunner).mockReset());

  it('runs the program with the input and shows output, time and exit code', async () => {
    const { runner } = fakeRunner((request, worker) => {
      worker.print(`got ${request.stdin}`);
      worker.exit({ exitCode: 3, timeMs: 81 });
    });
    use(runner);
    const { user } = renderWithProviders(<PythonCheckPage />);
    await screen.findByText('Ready to run');
    await user.clear(screen.getByLabelText('Standard input'));
    await user.type(screen.getByLabelText('Standard input'), '42');
    await user.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Ended with an error')).toBeInTheDocument();
    expect(screen.getByText('81 ms')).toBeInTheDocument();
    expect(screen.getByText('Exit code').nextSibling).toHaveTextContent('3');
    expect(screen.getByRole('region', { name: 'Program output' })).toHaveTextContent('got 42');
  });

  it('stops a running program', async () => {
    const { runner, workers } = fakeRunner(() => undefined);
    use(runner);
    const { user } = renderWithProviders(<PythonCheckPage />);
    await user.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(workers[0]!.runs).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument();
  });

  it('says why Python could not be loaded and offers to try again', async () => {
    const loadRuntime = vi.fn().mockRejectedValueOnce(new Error('No network')).mockResolvedValue({});
    use(fakeRunner(() => undefined, { loadRuntime }).runner);
    const { user } = renderWithProviders(<PythonCheckPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No network');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Ready to run')).toBeInTheDocument();
  });
});
