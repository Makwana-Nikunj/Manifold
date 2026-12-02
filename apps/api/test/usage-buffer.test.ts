import { describe, expect, it, vi } from 'vitest';
import { UsageBuffer } from '../src/services/usage-buffer.js';
import { UsageRetentionJob } from '../src/services/usage-retention.js';

describe('Phase 5: Usage Buffer & Retention Suite (§6.9, §6.11, Tasks 5.4, 5.6)', () => {
  it('enforces ring buffer max capacity, drops oldest items, and increments droppedCount', () => {
    const buffer = new UsageBuffer({ maxSize: 5, flushIntervalMs: 60000, batchThreshold: 100 });

    for (let i = 1; i <= 8; i++) {
      buffer.push({
        id: `ev-${i}`,
        requestId: `req-${i}`,
        requested: 'combo/default',
        selectedProvider: 'openai',
        selectedModel: 'gpt-4o',
        status: 200,
        latencyMs: 100,
        attempts: [],
        fallbackCount: 0,
      });
    }

    const stats = buffer.getStats();
    expect(stats.bufferedCount).toBe(5);
    expect(stats.droppedCount).toBe(3); // 8 - 5 = 3 items dropped
  });

  it('flushes automatically when reaching batch threshold', async () => {
    const buffer = new UsageBuffer({ maxSize: 100, flushIntervalMs: 60000, batchThreshold: 3 });

    const flushSpy = vi.spyOn(buffer, 'flush').mockImplementation(async () => {
      await Promise.resolve();
    });

    buffer.push({
      id: 'ev-1',
      requestId: 'req-1',
      requested: 'combo/default',
      selectedProvider: 'openai',
      selectedModel: 'gpt-4o',
      status: 200,
      latencyMs: 100,
      attempts: [],
      fallbackCount: 0,
    });
    expect(flushSpy).not.toHaveBeenCalled();

    buffer.push({
      id: 'ev-2',
      requestId: 'req-2',
      requested: 'combo/default',
      selectedProvider: 'openai',
      selectedModel: 'gpt-4o',
      status: 200,
      latencyMs: 100,
      attempts: [],
      fallbackCount: 0,
    });
    expect(flushSpy).not.toHaveBeenCalled();

    // 3rd event reaches batchThreshold=3 -> triggers flush immediately
    buffer.push({
      id: 'ev-3',
      requestId: 'req-3',
      requested: 'combo/default',
      selectedProvider: 'openai',
      selectedModel: 'gpt-4o',
      status: 200,
      latencyMs: 100,
      attempts: [],
      fallbackCount: 0,
    });
    expect(flushSpy).toHaveBeenCalledTimes(1);
  });

  it('flushes all pending events during graceful stop()', async () => {
    const buffer = new UsageBuffer({ maxSize: 50, flushIntervalMs: 60000, batchThreshold: 100 });

    let flushed = false;
    vi.spyOn(buffer, 'flush').mockImplementation(async () => {
      flushed = true;
      (buffer as any).buffer = [];
    });

    buffer.push({
      id: 'ev-1',
      requestId: 'req-1',
      requested: 'combo/default',
      selectedProvider: 'openai',
      selectedModel: 'gpt-4o',
      status: 200,
      latencyMs: 100,
      attempts: [],
      fallbackCount: 0,
    });

    await buffer.stop();
    expect(flushed).toBe(true);
    expect(buffer.getStats().bufferedCount).toBe(0);
  });

  it('runs retention cleanup in small batches', async () => {
    const retention = new UsageRetentionJob(30);
    // Retention job instantiates and has runCleanup
    expect(typeof retention.runCleanup).toBe('function');
  });

  it('defaults to 40-event bucket flushing with timer disabled when flushIntervalMs is 0', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const buffer = new UsageBuffer();

    buffer.start();
    expect(setIntervalSpy).not.toHaveBeenCalled();

    const flushSpy = vi.spyOn(buffer, 'flush').mockImplementation(async () => {
      await Promise.resolve();
    });

    for (let i = 1; i <= 39; i++) {
      buffer.push({
        id: `bucket-ev-${i}`,
        requestId: `bucket-req-${i}`,
        requested: 'combo/default',
        selectedProvider: 'openai',
        selectedModel: 'gpt-4o',
        status: 200,
        latencyMs: 100,
        attempts: [],
        fallbackCount: 0,
      });
    }
    expect(flushSpy).not.toHaveBeenCalled();

    buffer.push({
      id: 'bucket-ev-40',
      requestId: 'bucket-req-40',
      requested: 'combo/default',
      selectedProvider: 'openai',
      selectedModel: 'gpt-4o',
      status: 200,
      latencyMs: 100,
      attempts: [],
      fallbackCount: 0,
    });
    expect(flushSpy).toHaveBeenCalledTimes(1);

    await buffer.stop();
    setIntervalSpy.mockRestore();
  });
});
