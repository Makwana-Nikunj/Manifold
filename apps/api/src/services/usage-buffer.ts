import { USAGE_FLUSH_BATCH_SIZE, USAGE_FLUSH_INTERVAL_MS } from '@manifold/shared';
import type { NewUsageEvent, NewUsageStep } from '../db/repositories.js';
import { usageRepo } from '../db/repositories.js';
import { getDb } from '../db/client.js';
import { logger } from '../observability/index.js';

export interface UsageBufferOptions {
  maxSize?: number;
  maxStepsSize?: number;
  flushIntervalMs?: number;
  batchThreshold?: number;
}

/**
 * In-memory UsageBuffer (§6.10, Task 11.6).
 * Ring buffer holding up to 5,000 events and 20,000 steps with drop-oldest semantics
 * and drop counters. Flushes asynchronously to Postgres on interval or threshold.
 */
export class UsageBuffer {
  private buffer: NewUsageEvent[] = [];
  private stepsBuffer: NewUsageStep[] = [];
  private readonly maxEventsSize: number;
  private readonly maxStepsSize: number;
  private flushIntervalMs: number;
  private batchThreshold: number;
  private flushTimer: NodeJS.Timeout | null = null;
  private droppedEventsCount = 0;
  private droppedStepsCount = 0;
  private isFlushing = false;
  private isStopped = false;
  private currentFlushPromise: Promise<void> | null = null;

  constructor(opts?: UsageBufferOptions) {
    this.maxEventsSize = opts?.maxSize ?? 5000;
    this.maxStepsSize = opts?.maxStepsSize ?? 20000;
    this.flushIntervalMs = opts?.flushIntervalMs ?? USAGE_FLUSH_INTERVAL_MS;
    this.batchThreshold = opts?.batchThreshold ?? USAGE_FLUSH_BATCH_SIZE;
  }

  public configure(opts: { flushIntervalMs?: number; batchThreshold?: number }): void {
    if (opts.flushIntervalMs !== undefined) {
      this.flushIntervalMs = opts.flushIntervalMs;
    }
    if (opts.batchThreshold !== undefined) {
      this.batchThreshold = opts.batchThreshold;
    }
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
      this.start();
    }
  }

  public start(): void {
    if (this.flushTimer || this.isStopped) return;
    if (this.flushIntervalMs <= 0) return;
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
   * Push a usage event and optional granular steps into the in-memory ring buffer.
   * Never throws or blocks the caller.
   */
  public push(event: NewUsageEvent, steps?: NewUsageStep[]): void {
    if (this.isStopped) return;

    if (this.buffer.length >= this.maxEventsSize) {
      // Ring buffer semantics: drop oldest item
      this.buffer.shift();
      this.droppedEventsCount++;
      if (this.droppedEventsCount % 500 === 1) {
        logger.warn(
          { droppedCount: this.droppedEventsCount, bufferSize: this.buffer.length },
          'Usage buffer dropped oldest events due to capacity limit',
        );
      }
    }

    this.buffer.push(event);

    if (steps && steps.length > 0) {
      for (const step of steps) {
        if (this.stepsBuffer.length >= this.maxStepsSize) {
          this.stepsBuffer.shift();
          this.droppedStepsCount++;
          if (this.droppedStepsCount % 1000 === 1) {
            logger.warn(
              { droppedCount: this.droppedStepsCount, bufferSize: this.stepsBuffer.length },
              'Usage buffer dropped oldest steps due to capacity limit',
            );
          }
        }
        this.stepsBuffer.push(step);
      }
    }

    // Flush immediately if buffer reaches bucket threshold
    if (
      (this.buffer.length >= this.batchThreshold ||
        this.stepsBuffer.length >= this.batchThreshold * 4) &&
      !this.isFlushing
    ) {
      void this.flush();
    }
  }

  /**
   * Flush pending events and steps from the buffer to Neon PostgreSQL.
   */
  public async flush(): Promise<void> {
    while (this.isFlushing) {
      if (this.currentFlushPromise) {
        await this.currentFlushPromise;
      } else {
        break;
      }
    }

    if (this.buffer.length === 0 && this.stepsBuffer.length === 0) return;
    this.isFlushing = true;

    this.currentFlushPromise = (async () => {
      // Drain current buffers
      const batchEvents = this.buffer.splice(0, this.buffer.length);
      const batchSteps = this.stepsBuffer.splice(0, this.stepsBuffer.length);

      try {
        const db = getDb();
        if (batchEvents.length > 0) {
          await usageRepo.insertBatch(db, batchEvents);
        }
        if (batchSteps.length > 0) {
          await usageRepo.insertStepsBatch(db, batchSteps);
        }
      } catch (err) {
        logger.warn(
          { err, batchEventsSize: batchEvents.length, batchStepsSize: batchSteps.length },
          'Failed to flush usage events to database; re-queueing events',
        );
        // Re-queue items that fit back into buffers
        const roomEvents = this.maxEventsSize - this.buffer.length;
        if (roomEvents > 0) {
          const toRequeue = batchEvents.slice(-roomEvents);
          this.buffer.unshift(...toRequeue);
        }
        const roomSteps = this.maxStepsSize - this.stepsBuffer.length;
        if (roomSteps > 0) {
          const toRequeueSteps = batchSteps.slice(-roomSteps);
          this.stepsBuffer.unshift(...toRequeueSteps);
        }
      }
    })().finally(() => {
      this.isFlushing = false;
      this.currentFlushPromise = null;
    });

    await this.currentFlushPromise;
  }

  public getStats() {
    return {
      bufferedCount: this.buffer.length,
      bufferedStepsCount: this.stepsBuffer.length,
      droppedCount: this.droppedEventsCount,
      droppedStepsCount: this.droppedStepsCount,
      maxSize: this.maxEventsSize,
      maxStepsSize: this.maxStepsSize,
      isFlushing: this.isFlushing,
    };
  }

  public clear(): void {
    this.buffer = [];
    this.stepsBuffer = [];
    this.droppedEventsCount = 0;
    this.droppedStepsCount = 0;
  }
}

export const defaultUsageBuffer = new UsageBuffer();
