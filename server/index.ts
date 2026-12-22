import { createApp } from './app';
import { bootstrapAdmin } from './auth/service';
import { loadConfig } from './config';
import type { AppContext } from './context';
import { openDatabase } from './db';
import { consoleLogger, errorFields } from './lib/logger';
import { startSweeper } from './modules/lifecycle';
import { startGrader } from './modules/grading';
import { PythonPool } from './sandbox/pool';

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
      await grader.stop();
      await pool.close();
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
