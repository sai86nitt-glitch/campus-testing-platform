import { act, renderHook, waitFor, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeRunner } from './fakeRuntime';
import { ProgramOutput } from './ProgramOutput';
import { usePythonRunner } from './usePythonRunner';

describe('usePythonRunner', () => {
  it('loads Python on mount, shows output while the program runs and the result afterwards', async () => {
    const { runner, workers } = fakeRunner((_, worker) => worker.print('one\n'));
    const { result } = renderHook(() => usePythonRunner({ runner }));
    await waitFor(() => expect(result.current.load.status).toBe('ready'));

    act(() => void result.current.run({ code: '' }));
    expect(result.current).toMatchObject({ running: 'program', output: [], result: null });
    await waitFor(() => expect(result.current.output).toEqual([{ stream: 'stdout', text: 'one\n' }]));

    await act(async () => {
      workers[0]!.print('two\n');
      workers[0]!.print('oops\n', 'stderr');
      workers[0]!.exit({ exitCode: 1 });
    });
    expect(result.current.running).toBeNull();
    expect(result.current.result).toMatchObject({ status: 'runtime_error', exitCode: 1 });
    expect(result.current.output).toEqual([
      { stream: 'stdout', text: 'one\ntwo\n' },
      { stream: 'stderr', text: 'oops\n' },
    ]);
  });

  it('cancels, resets and stops the program when the component goes away', async () => {
    const { runner, workers } = fakeRunner(() => undefined);
    const { result, unmount } = renderHook(() => usePythonRunner({ runner }));
    act(() => void result.current.run({ code: 'a' }));
    await act(async () => result.current.cancel());
    expect(result.current).toMatchObject({ running: null, result: { status: 'cancelled' } });

    act(() => void result.current.run({ code: 'b' }));
    await act(async () => result.current.reset());
    expect(result.current).toMatchObject({ running: null, result: null, output: [] });

    act(() => void result.current.run({ code: 'c' }));
    await waitFor(() => expect(workers.at(-1)!.runs).toHaveLength(1));
    const last = workers.at(-1)!;
    unmount();
    expect(last.terminated).toBe(true);
  });

  it('ignores a run that was replaced by a newer one', async () => {
    const { runner } = fakeRunner((request, worker) => {
      if (request.code === 'new') {
        worker.print('new');
        worker.exit();
      }
    });
    const { result } = renderHook(() => usePythonRunner({ runner }));
    await act(async () => {
      void result.current.run({ code: 'old' });
      await result.current.run({ code: 'new' });
    });
    expect(result.current).toMatchObject({ running: null, result: { status: 'ok', stdout: 'new' } });
  });

  it('shows sample results as they finish', async () => {
    const { runner, workers } = fakeRunner((request, worker) => {
      if (request.stdin === 'wait') return;
      worker.print('2');
      worker.exit();
    });
    const { result } = renderHook(() => usePythonRunner({ runner }));
    const cases = [
      { input: '1', expectedOutput: '2' },
      { input: 'wait', expectedOutput: '2' },
    ];
    act(() => void result.current.runSamples('', cases, 1000));
    await waitFor(() => expect(result.current.samples).toHaveLength(1));
    expect(result.current).toMatchObject({ running: 'samples', samples: [{ status: 'passed' }] });
    await waitFor(() => expect(workers[0]!.runs).toHaveLength(2));
    await act(async () => workers[0]!.exit());
    expect(result.current).toMatchObject({
      running: null,
      samples: [{ status: 'passed' }, { status: 'wrong_answer' }],
    });
  });
});

describe('ProgramOutput', () => {
  it('shows the start and the end of a very long output and says how much is missing', () => {
    render(
      <ProgramOutput
        output={[
          { stream: 'stdout', text: `first${'x'.repeat(200_000)}` },
          { stream: 'stderr', text: 'ValueError: last' },
        ]}
      />,
    );
    const region = screen.getByRole('region', { name: 'Program output' });
    expect(region.textContent).toMatch(/^firstx/);
    expect(region.textContent).toMatch(/ValueError: last$/);
    expect(region.textContent!.length).toBeLessThan(51_000);
    // 5 + 200,000 + 16 characters, 50,000 of them shown.
    expect(screen.getByText(/characters not shown/).textContent!.replace(/\D/g, '')).toBe('150021');
  });

  it('shows the placeholder until there is output', () => {
    render(<ProgramOutput output={[]} empty="Nothing yet" />);
    expect(screen.getByRole('region')).toHaveTextContent('Nothing yet');
  });
});
