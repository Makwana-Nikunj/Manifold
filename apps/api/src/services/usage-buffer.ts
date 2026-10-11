import type { NewUsageEvent } from '../db/repositories.js';
import { usageRepo } from '../db/repositories.js';
import { getDb } from '../db/client.js';
import { logger } from '../observability/index.js';

export interface UsageBufferOptions {
  maxSize?: number;
  flushIntervalMs?: number;
  batchThreshold?: number;
}

export class UsageBuffer {
  private buffer: NewUsageEvent[] = [];
  private readonly maxSize: number;
  private readonly flushIntervalMs: number;
  private readonly batchThreshold: number;
  private flushTimer: NodeJS.Timeout | null = null;
  private droppedCount = 0;
  private isFlushing = false;
  private isStopped = false;

  constructor(opts?: UsageBufferOptions) {
    this.maxSize = opts?.maxSize ?? 5000;
    this.flushIntervalMs = opts?.flushIntervalMs ?? 5000;
    this.batchThreshold = opts?.batchThreshold ?? 100;
  }

  public start(): void {
    if (this.flushTimer || this.isStopped) return;
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.flushIntervalMs);
    this.flushTimer.unref();
  }

  public async stop(): Promise<void> {
    this.isStopped = true;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    // Perform final drain flush
    await this.flush();
  }

  /**
   * Push a usage event into the in-memory ring buffer.
   * Never throws or blocks the caller.
   */
  public push(event: NewUsageEvent): void {
    if (this.isStopped) return;

    if (this.buffer.length >= this.maxSize) {
      // Ring buffer semantics: drop oldest item
      this.buffer.shift();
      this.droppedCount++;
      if (this.droppedCount % 500 === 1) {
        logger.warn(
          { droppedCount: this.droppedCount, bufferSize: this.buffer.length },
          'Usage buffer dropped oldest events due to capacity limit',
        );
      }
    }

    this.buffer.push(event);

    // Flush immediately if buffer reaches threshold
    if (this.buffer.length >= this.batchThreshold && !this.isFlushing) {
      void this.flush();
    }
  }

  /**
   * Flush pending events from the buffer to Neon PostgreSQL.
   */
  public async flush(): Promise<void> {
    if (this.isFlushing || this.buffer.length === 0) return;
    this.isFlushing = true;

    // Drain current buffer
    const batch = this.buffer.splice(0, this.buffer.length);

    try {
      const db = getDb();
      await usageRepo.insertBatch(db, batch);
    } catch (err) {
      logger.warn(
        { err, batchSize: batch.length },
        'Failed to flush usage events to database; re-queueing events',
      );
      // Re-queue items that fit back into buffer
      const room = this.maxSize - this.buffer.length;
      if (room > 0) {
        const toRequeue = batch.slice(-room);
        this.buffer.unshift(...toRequeue);
      }
    } finally {
      this.isFlushing = false;
    }
  }

  public getStats() {
    return {
      bufferedCount: this.buffer.length,
      droppedCount: this.droppedCount,
      maxSize: this.maxSize,
      isFlushing: this.isFlushing,
    };
  }

  public clear(): void {
    this.buffer = [];
    this.droppedCount = 0;
  }
}

export const defaultUsageBuffer = new UsageBuffer();
