import { getDb } from '../db/client.js';
import { usageRepo } from '../db/repositories.js';
import { logger } from '../observability/index.js';

export class UsageRetentionJob {
  private timer: NodeJS.Timeout | null = null;
  private readonly retentionDays: number;
  private isRunning = false;

  constructor(retentionDays = 30) {
    this.retentionDays = retentionDays;
  }

  public start(intervalMs = 24 * 60 * 60 * 1000): void {
    if (this.timer) return;
    // Run initial cleanup in background after 60s
    setTimeout(() => {
      void this.runCleanup();
    }, 60_000).unref();

    this.timer = setInterval(() => {
      void this.runCleanup();
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async runCleanup(): Promise<number> {
    if (this.isRunning) return 0;
    this.isRunning = true;

    try {
      const db = getDb();
      const cutoffDate = new Date(Date.now() - this.retentionDays * 24 * 60 * 60 * 1000);
      let totalDeleted = 0;
      let deletedInBatch = 0;

      // Delete in batches of 5,000 until no more old records remain (FR-8.5, Task 5.6)
      do {
        deletedInBatch = await usageRepo.deleteOlderThan(db, cutoffDate, 5000);
        totalDeleted += deletedInBatch;
      } while (deletedInBatch >= 5000);

      if (totalDeleted > 0) {
        logger.info(
          { totalDeleted, cutoffDate: cutoffDate.toISOString() },
          'Usage retention cleanup completed',
        );
      }

      return totalDeleted;
    } catch (err) {
      logger.warn({ err }, 'Usage retention cleanup encountered an error');
      return 0;
    } finally {
      this.isRunning = false;
    }
  }
}

export const defaultUsageRetentionJob = new UsageRetentionJob();
