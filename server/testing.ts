/**
 * Test helpers. Every server test file builds its own isolated harness:
 *
 *   const h = await createHarness();
 *   const res = await h.agent.get('/api/admin/tests');   // signed-in admin
 *   h.clock.advance(60_000);
 *   await h.close();
 */
import type { Express } from 'express';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from './app';
import { loadConfig, type Config } from './config';
import type { AppContext } from './context';
import { openDatabase } from './db';
import { toAdminUser } from './db/queries';
import type { AdminRow } from './db/rows';
import { hashPassword } from './lib/crypto';
import { silentLogger } from './lib/logger';
import { PythonPool, type PythonRunner, type PythonRunRequest } from './sandbox/pool';
import type { AdminUser, RunResult } from '../shared/types';

export const TEST_ADMIN = { email: 'admin@test.local', password: 'correct-horse-battery', name: 'Test Admin' };
/** 2026-01-15T10:00:00Z */
export const TEST_EPOCH = 1768471200000;

export interface TestClock {
  now(): number;
  set(time: number): void;
  advance(ms: number): void;
}

export function createClock(start = TEST_EPOCH): TestClock {
  let t = start;
  return {
    now: () => t,
    set: (time) => {
      t = time;
    },
    advance: (ms) => {
      t += ms;
    },
  };
}

/**
 * Scriptable stand-in for the Python sandbox. By default every run succeeds and echoes stdin to stdout;
 * pass a handler to decide the result from the request.
 */
export class FakePython implements PythonRunner {
  readonly calls: PythonRunRequest[] = [];
  constructor(private handler?: (request: PythonRunRequest) => Partial<RunResult> | Promise<Partial<RunResult>>) {}
  setHandler(handler: (request: PythonRunRequest) => Partial<RunResult> | Promise<Partial<RunResult>>): void {
    this.handler = handler;
  }
  async run(request: PythonRunRequest): Promise<RunResult> {
    this.calls.push(request);
    const partial = this.handler ? await this.handler(request) : { stdout: request.stdin ?? '' };
    return { status: 'ok', exitCode: 0, stdout: '', stderr: '', timeMs: 1, outputTruncated: false, ...partial };
  }
}

let sharedPool: PythonPool | null = null;
/** One real sandbox pool per test process (tests that need actual Python). Never closed explicitly. */
export function realPython(): PythonPool {
  sharedPool ??= new PythonPool({
    wasmPath: fileURLToPath(new URL('../runtime/python/python.wasm', import.meta.url)),
    size: 2,
  });
  return sharedPool;
}

export interface TestContextOptions {
  python?: PythonRunner;
  config?: Partial<Config>;
  startAt?: number;
}

export function createTestContext(options: TestContextOptions = {}): { ctx: AppContext; clock: TestClock } {
  const clock = createClock(options.startAt);
  const config: Config = {
    ...loadConfig({ NODE_ENV: 'test', DB_PATH: ':memory:' }),
    baseUrl: 'http://test.local',
    ...options.config,
  };
  const ctx: AppContext = {
    config,
    db: openDatabase(':memory:'),
    now: clock.now,
    python: options.python ?? new FakePython(),
    logger: silentLogger,
    kickGrader: () => {},
  };
  return { ctx, clock };
}

let adminHash: Promise<string> | null = null;

/** Inserts the standard test admin (owner) without going through the API. */
export async function insertTestAdmin(ctx: AppContext, overrides: Partial<{ email: string; role: 'owner' | 'admin'; name: string }> = {}): Promise<AdminUser> {
  adminHash ??= hashPassword(TEST_ADMIN.password);
  const info = ctx.db
    .prepare('INSERT INTO admins (email, name, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
    .run(overrides.email ?? TEST_ADMIN.email, overrides.name ?? TEST_ADMIN.name, await adminHash, overrides.role ?? 'owner', ctx.now());
  return toAdminUser(ctx.db.prepare('SELECT * FROM admins WHERE id = ?').get(info.lastInsertRowid) as AdminRow);
}

export interface Harness {
  ctx: AppContext;
  app: Express;
  clock: TestClock;
  admin: AdminUser;
  /** supertest agent already signed in as the test admin (keeps the session cookie). */
  agent: ReturnType<typeof request.agent>;
  /** Unauthenticated supertest client. */
  anon: ReturnType<typeof request>;
  close(): Promise<void>;
}

export async function createHarness(options: TestContextOptions = {}): Promise<Harness> {
  const { ctx, clock } = createTestContext(options);
  const app = createApp(ctx);
  const admin = await insertTestAdmin(ctx);
  const agent = request.agent(app);
  const res = await agent.post('/api/admin/auth/login').send({ email: TEST_ADMIN.email, password: TEST_ADMIN.password });
  if (res.status !== 200) throw new Error(`test login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    ctx,
    app,
    clock,
    admin,
    agent,
    anon: request(app),
    close: async () => {
      ctx.db.close();
    },
  };
}
