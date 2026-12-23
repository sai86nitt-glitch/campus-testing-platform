import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_APP_NAME } from '../shared/constants';

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  /** Absolute path of the SQLite file, or ':memory:'. */
  dbPath: string;
  /** Public origin (no trailing slash) used in links; null = derive from each request. */
  baseUrl: string | null;
  appName: string;
  adminBootstrap: { email: string; password: string; name: string } | null;
  trustProxy: boolean | number | string;
  cookieSecure: 'auto' | boolean;
  graderConcurrency: number;
  defaultTimezone: string;
  pythonWasmPath: string;
  /** Directory of the built SPA (dist/web); served in production when it exists. */
  webDistDir: string;
  sessionTtlMs: number;
}

/** Walks up from this file until the directory that contains runtime/python/python.wasm. */
export function findProjectRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'runtime', 'python', 'python.wasm'))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

function parseTrustProxy(value: string | undefined): boolean | number | string {
  if (value == null || value === '') return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return /^\d+$/.test(value) ? Number(value) : value;
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode =
    env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development';
  const root = findProjectRoot();
  const dataDir = resolve(env.DATA_DIR ?? join(root, 'data'));
  const cores = availableParallelism();
  const concurrency = Number(env.GRADER_CONCURRENCY);
  const baseUrl = env.BASE_URL?.trim().replace(/\/+$/, '') || null;
  if (baseUrl && !/^https?:\/\//.test(baseUrl))
    throw new Error('BASE_URL must start with http:// or https://');
  const tz = env.DEFAULT_TIMEZONE?.trim() || 'Asia/Kolkata';
  if (!isValidTimeZone(tz)) throw new Error(`DEFAULT_TIMEZONE is not a valid IANA time zone: ${tz}`);

  let adminBootstrap: Config['adminBootstrap'] = null;
  if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) {
    adminBootstrap = {
      email: env.ADMIN_EMAIL.trim().toLowerCase(),
      password: env.ADMIN_PASSWORD,
      name: env.ADMIN_NAME?.trim() || 'Administrator',
    };
  }

  return {
    env: mode,
    port: Number(env.PORT) || 3000,
    dbPath: env.DB_PATH ?? join(dataDir, 'campus-testing.db'),
    baseUrl,
    appName: env.APP_NAME?.trim() || DEFAULT_APP_NAME,
    adminBootstrap,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    cookieSecure: env.COOKIE_SECURE === 'true' ? true : env.COOKIE_SECURE === 'false' ? false : 'auto',
    graderConcurrency:
      Number.isInteger(concurrency) && concurrency >= 1
        ? Math.min(concurrency, 16)
        : Math.max(1, Math.min(4, cores - 1)),
    defaultTimezone: tz,
    pythonWasmPath: env.PYTHON_WASM_PATH ?? join(root, 'runtime', 'python', 'python.wasm'),
    webDistDir: join(root, 'dist', 'web'),
    sessionTtlMs: 7 * 24 * 3_600_000,
  };
}
