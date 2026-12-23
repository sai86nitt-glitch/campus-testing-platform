import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from './app';
import { bootstrapAdmin } from './auth/service';
import { loadConfig } from './config';
import type { AppContext } from './context';
import { openDatabase } from './db';
import { consoleLogger, errorFields } from './lib/logger';
import { startSweeper } from './modules/lifecycle';
import { startGrader } from './modules/grading';
import { PythonPool } from './sandbox/pool';

/** How long a shutdown waits for answers that are being graded before it closes the database. */
const SHUTDOWN_GRACE_MS = 8_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = consoleLogger;
  const db = openDatabase(config.dbPath);
  const pool = new PythonPool({ wasmPath: config.pythonWasmPath, size: config.graderConcurrency });
  const ctx: AppContext = { config, db, now: () => Date.now(), python: pool, logger, kickGrader: () => {} };

  await bootstrapAdmin(ctx);
  await pool.init();
  const grader = startGrader(ctx);
  const sweeper = startSweeper(ctx);

  const app = createApp(ctx);
  const server = app.listen(config.port, () => {
    logger.info(`${config.appName} listening`, {
      port: config.port,
      env: config.env,
      database: config.dbPath,
      graderWorkers: config.graderConcurrency,
    });
  });
  server.keepAliveTimeout = 65_000;

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down`);
    sweeper.stop();
    server.close();
    server.closeIdleConnections?.();
    try {
      // A container runtime kills the process about ten seconds after SIGTERM, and one answer may take
      // minutes to grade. Past the grace period the database is closed cleanly anyway: answers whose
      // grading was cut off are picked up again when the server starts.
      const drained = await Promise.race([
        grader.stop().then(() => true),
        delay(SHUTDOWN_GRACE_MS, false, { ref: false }),
      ]);
      if (drained) await pool.close();
      else logger.warn('Grading was still running at shutdown; it continues after the restart');
      db.close();
    } catch (error) {
      logger.error('Error during shutdown', errorFields(error));
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error) => {
  consoleLogger.error('Failed to start', errorFields(error));
  process.exit(1);
});
