/**
 * Application entry point.
 *
 * 1. Load and validate config (exits on failure).
 * 2. Initialize database connection pool.
 * 3. Verify environment matches recorded database environment.
 * 4. Load in-memory snapshot with backoff on failure.
 * 5. Build and run Fastify server.
 * 6. Handle graceful shutdown (stop accepting, drain in-flight, close DB pool).
 *
 * FR-11.3: Graceful shutdown stops accepting, drains in-flight, flushes usage, closes pool.
 */

import { SHUTDOWN_DRAIN_MS } from '@manifold/shared';
import { loadConfig } from './config/index.js';
import { closeDb, initDb } from './db/client.js';
import { healthTracker, logger } from './observability/index.js';
import { buildServer } from './server.js';
import { verifyEnvironment } from './services/environment-guard.js';
import { defaultUsageBuffer } from './services/usage-buffer.js';
import { defaultUsageRetentionJob } from './services/usage-retention.js';
import { defaultBudgetLedger } from './services/budget-ledger.js';
import { hydrateBudgetLedger } from './services/budget-hydration.js';
import { setSnapshotManager, SnapshotManager } from './snapshot/index.js';
import { initOAuthServices } from './services/oauth/index.js';
import { keepAlive } from './scripts/keep-alive.js';

async function main() {
  // Step 1: Load and validate configuration
  const config = loadConfig();
  logger.info({ env: config.APP_ENV, nodeEnv: config.NODE_ENV }, 'Configuration loaded');

  // Step 2: Initialize database client and pool
  const { db } = initDb({ config });

  // Step 3: Check database environment and bootstrap status
  try {
    const envCheck = await verifyEnvironment(db, config.APP_ENV);
    if (envCheck.status === 'bootstrap_required') {
      logger.warn('Database is reachable but not bootstrapped. Run npm run bootstrap.');
      healthTracker.markBootstrapRequired();
    } else {
      healthTracker.markDbSuccess();
    }
  } catch (err) {
    // Fatal environment mismatch must crash immediately (§6.16)
    if ((err as Error).message.includes('FATAL: Environment mismatch')) {
      logger.fatal({ err }, 'Environment mismatch detected at startup');
      throw err;
    }
    logger.warn({ err }, 'Initial database probe failed. Will retry in background.');
  }

  // Step 4: Snapshot manager with background retry loop
  const snapshotManager = new SnapshotManager({
    db,
    config,
    refreshIntervalMs: config.SNAPSHOT_REFRESH_INTERVAL_MS,
  });
  setSnapshotManager(snapshotManager);

  // Step 4b: Initialize OAuth services (§5, §6, Phase 16 & 17)
  const { flowStore, refresher, coordinator } = initOAuthServices({
    db,
    config,
    snapshotManager,
  });

  void flowStore.abortPendingDeviceFlowsOnBoot().catch((err: unknown) => {
    logger.warn({ err: (err as Error).message }, 'Failed aborting pending device flows on boot');
  });
  void flowStore.sweepExpiredFlows().catch((err: unknown) => {
    logger.warn({ err: (err as Error).message }, 'Failed sweeping expired OAuth flows on boot');
  });

  if (config.ENABLE_OAUTH_PROVIDERS) {
    refresher.start();
  }

  let shuttingDown = false;

  async function startSnapshotLoop() {
    let delayMs = 1000;
    while (!shuttingDown) {
      try {
        const envCheck = await verifyEnvironment(db, config.APP_ENV);
        if (envCheck.status === 'bootstrap_required') {
          healthTracker.markBootstrapRequired();
          await new Promise((r) => setTimeout(r, Math.min(delayMs, 5000)));
          continue;
        }

        await snapshotManager.refresh();
        healthTracker.markSnapshotLoaded();
        healthTracker.markDbSuccess();
        snapshotManager.startPeriodicRefresh();
        void hydrateBudgetLedger(db, defaultBudgetLedger);
        logger.info(
          { version: snapshotManager.getSnapshot()?.version },
          'Configuration snapshot loaded successfully',
        );
        break;
      } catch (err) {
        if ((err as Error).message.includes('FATAL: Environment mismatch')) {
          logger.fatal({ err }, 'Environment mismatch detected during snapshot refresh');
          process.exit(1);
        }
        logger.warn(
          { err, retryInMs: delayMs },
          'Failed to load initial snapshot. Retrying with backoff...',
        );
        await new Promise((r) => setTimeout(r, delayMs));
        delayMs = Math.min(delayMs * 2, 30000);
      }
    }
  }

  // Start snapshot loading in the background (does not block HTTP server bind)
  void startSnapshotLoop();

  // Step 5: Build the server
  const server = await buildServer();

  // Step 6: Graceful shutdown handler
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.info({ signal }, 'Shutdown signal received, draining...');

    const forceTimer = setTimeout(() => {
      logger.error('Forced shutdown — drain deadline exceeded');
      process.exit(1);
    }, SHUTDOWN_DRAIN_MS);
    forceTimer.unref();

    try {
      refresher.stop();
      coordinator.pollerRegistry.cancelAll();
      snapshotManager.stopPeriodicRefresh();
      defaultUsageRetentionJob.stop();

      // Flush remaining buffered usage events before closing database pool (FR-11.3)
      await defaultUsageBuffer.stop();

      // Stop accepting new connections and drain in-flight requests
      await server.close();
      logger.info('Server closed gracefully');

      // Close database pool
      await closeDb();
      logger.info('Database pool closed');

      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'Error during shutdown');
      clearTimeout(forceTimer);
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Unhandled rejection');
  });

  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception — shutting down');
    void shutdown('uncaughtException');
  });

  // Step 7: Start background usage buffer, retention job, and keep-alive
  defaultUsageBuffer.configure({
    flushIntervalMs: config.USAGE_FLUSH_INTERVAL_MS,
    batchThreshold: config.USAGE_FLUSH_BATCH_SIZE,
  });
  defaultUsageBuffer.start();
  defaultUsageRetentionJob.start();
  keepAlive();

  // Step 8: Start listening
  try {
    const address = await server.listen({
      port: config.PORT,
      host: '0.0.0.0',
    });
    logger.info({ address, env: config.APP_ENV }, '🚀 Manifold Gateway is running');
  } catch (err) {
    logger.fatal({ err }, 'Failed to start server');
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Fatal startup error');
  process.exit(1);
});
