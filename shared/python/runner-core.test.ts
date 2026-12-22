import { describe, expect, it } from 'vitest';
import {
  PYTHON_MEMORY_LAYOUT,
  RECURSION_NOTE,
  runPythonSync,
  stackGuardTouched,
  toRunResult,
  type RawRunResult,
} from './runner-core.js';

const PAGE = 65536;
const MB = 1024 * 1024;

const raw = (over: Partial<RawRunResult>): RawRunResult => ({
  exitCode: 0,
  trap: null,
  outputTruncated: false,
  stdout: '',
  stderr: '',
  timeMs: 12.4,
  memoryBytes: 30 * MB,
  memoryMaxBytes: 256 * MB,
  ...over,
});

describe('the memory layout of the prepared runtime', () => {
  it('adds a guard zone and the stack on top of what upstream ships', () => {
    const { upstreamInitialPages, guardPages, stackPages, initialPages } = PYTHON_MEMORY_LAYOUT;
    expect(initialPages).toBe(upstreamInitialPages + guardPages + stackPages);
    expect(guardPages * PAGE).toBeGreaterThanOrEqual(MB);
  });

  it('notices any write into the guard zone, and nothing next to it', () => {
    const { upstreamInitialPages, guardPages, initialPages } = PYTHON_MEMORY_LAYOUT;
    const start = upstreamInitialPages * PAGE;
    const end = start + guardPages * PAGE;
    const memory = new Uint8Array(initialPages * PAGE);
    // The heap below and the stack above are in use in every run.
    memory[start - 1] = 1;
    memory[end] = 1;
    expect(stackGuardTouched(memory.buffer)).toBe(false);
    for (const at of [start, start + 12_345, end - 1]) {
      memory[at] = 0x80;
      expect(stackGuardTouched(memory.buffer)).toBe(true);
      memory[at] = 0;
    }
    expect(stackGuardTouched(memory.buffer)).toBe(false);
  });

  it('refuses a module with another layout instead of misreading its memory', () => {
    // (module (memory (export "memory") 1) (func (export "_start")))
    const bytes = Uint8Array.from([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x04, 0x01, 0x60, 0x00, 0x00, 0x03, 0x02, 0x01,
      0x00, 0x05, 0x03, 0x01, 0x00, 0x01, 0x07, 0x13, 0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02,
      0x00, 0x06, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x00, 0x00, 0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b,
    ]);
    const result = runPythonSync(new WebAssembly.Module(bytes), { code: 'print(1)' });
    expect(result.exitCode).toBeNull();
    expect(result.trap).toMatch(/not the runtime prepared by scripts\/prepare-python-runtime\.mjs/);
    expect(result.stackOverflow).toBe(false);
  });
});

describe('toRunResult', () => {
  it('passes a clean run through', () => {
    expect(toRunResult(raw({ stdout: '5\n' }))).toEqual({
      status: 'ok',
      exitCode: 0,
      stdout: '5\n',
      stderr: '',
      timeMs: 12,
      outputTruncated: false,
    });
  });

  it('does not trust a run that wrote below its stack, even one that ended normally', () => {
    const result = toRunResult(raw({ stdout: '42\n', stackOverflow: true }));
    expect(result.status).toBe('runtime_error');
    expect(result.stderr).toBe('The program crashed: recursion too deep (interpreter stack exhausted).\n');
  });

  it('calls the engine running out of call stack "recursion too deep"', () => {
    const result = toRunResult(
      raw({ exitCode: null, trap: 'RangeError: Maximum call stack size exceeded', stderr: 'partial' }),
    );
    expect(result.status).toBe('runtime_error');
    expect(result.stderr).toBe(
      'partial\nThe program crashed: recursion too deep (interpreter stack exhausted).\n',
    );
  });

  it('calls an abort at the memory cap "out of memory", and the same abort elsewhere a crash', () => {
    const trap = 'RuntimeError: unreachable';
    expect(toRunResult(raw({ exitCode: null, trap, memoryBytes: 250 * MB }))).toMatchObject({
      status: 'memory_limit',
      stderr: 'The program crashed: out of memory.\n',
    });
    expect(toRunResult(raw({ exitCode: null, trap, memoryBytes: 40 * MB }))).toMatchObject({
      status: 'runtime_error',
      stderr: 'The program crashed: RuntimeError: unreachable\n',
    });
  });

  it('does not blame the memory limit for a memory fault far from the cap', () => {
    const result = toRunResult(raw({ exitCode: null, trap: 'RuntimeError: memory access out of bounds' }));
    expect(result.status).toBe('runtime_error');
    expect(result.stderr).toContain('memory access out of bounds');
    expect(result.stderr).not.toContain('out of memory');
  });

  it('recognises MemoryError as the memory limit', () => {
    const stderr = 'Traceback (most recent call last):\n  File "/sandbox/main.py", line 1\nMemoryError\n';
    expect(toRunResult(raw({ exitCode: 1, stderr })).status).toBe('memory_limit');
  });

  it('explains the recursion limits after an uncaught RecursionError only', () => {
    const traceback = 'Traceback (most recent call last):\n  File "/sandbox/main.py", line 4, in f\n';
    const uncaught = `${traceback}RecursionError: maximum recursion depth exceeded while calling a Python object\n`;
    expect(toRunResult(raw({ exitCode: 1, stderr: uncaught }))).toMatchObject({
      status: 'runtime_error',
      stderr: uncaught + RECURSION_NOTE,
    });
    // Printed by the program itself, or caught and followed by another error: no note.
    const other = `RecursionError: seen it\n${traceback}ValueError: bad input\n`;
    expect(toRunResult(raw({ exitCode: 1, stderr: other })).stderr).toBe(other);
    expect(toRunResult(raw({ exitCode: 0, stderr: uncaught })).stderr).toBe(uncaught);
  });

  it('puts the output limit first', () => {
    expect(toRunResult(raw({ exitCode: null, outputTruncated: true, stackOverflow: true })).status).toBe(
      'output_limit',
    );
  });
});
