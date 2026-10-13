import type { Secret } from '@manifold/shared';
import { logger } from '../../observability/index.js';
import type { OAuthDriver, OAuthTokens } from './types.js';

export interface DevicePollerOptions {
  flowId: string;
  driver: OAuthDriver;
  deviceCode: Secret;
  initialIntervalS: number;
  expiresAt: Date;
  onApproved: (tokens: OAuthTokens) => Promise<void>;
  onDenied: () => Promise<void>;
  onExpired: () => Promise<void>;
  onError: (err: unknown) => Promise<void>;
}

interface ActivePoll {
  abortController: AbortController;
  promise: Promise<void>;
}

export class DevicePollerRegistry {
  private activePollers = new Map<string, ActivePoll>();

  /**
   * Start a background poller for a device flow.
   * Ensures at most one poller runs per flow ID.
   */
  start(options: DevicePollerOptions): void {
    if (this.activePollers.has(options.flowId)) {
      logger.warn({ flowId: options.flowId }, 'Poller already running for device flow');
      return;
    }

    const abortController = new AbortController();
    const promise = this.runLoop(options, abortController.signal).finally(() => {
      this.activePollers.delete(options.flowId);
    });

    this.activePollers.set(options.flowId, { abortController, promise });
  }

  /**
   * Check if a poller is currently active for the flow.
   */
  has(flowId: string): boolean {
    return this.activePollers.has(flowId);
  }

  /**
   * Cancel and abort an active device poller.
   */
  cancel(flowId: string): boolean {
    const active = this.activePollers.get(flowId);
    if (!active) return false;

    active.abortController.abort();
    this.activePollers.delete(flowId);
    return true;
  }

  /**
   * Cancel all active pollers (e.g. during server shutdown).
   */
  cancelAll(): void {
    for (const [flowId, active] of this.activePollers.entries()) {
      active.abortController.abort();
      this.activePollers.delete(flowId);
    }
  }

  private async runLoop(options: DevicePollerOptions, signal: AbortSignal): Promise<void> {
    let intervalMs = Math.max(0.05, options.initialIntervalS) * 1000;
    const { flowId, driver, deviceCode, expiresAt } = options;

    if (!driver.pollDevice) {
      logger.error({ flowId }, 'Driver does not support device polling');
      await options.onError(new Error('Driver does not support pollDevice'));
      return;
    }

    while (!signal.aborted) {
      // Check if deadline exceeded
      if (Date.now() >= expiresAt.getTime()) {
        await options.onExpired();
        return;
      }

      // Wait interval
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => resolve(), intervalMs);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timeout);
              reject(new Error('Poller aborted'));
            },
            { once: true },
          );
        });
      } catch {
        // Aborted
        return;
      }

      if (signal.aborted) return;

      try {
        const result = await driver.pollDevice({
          deviceCode,
          signal,
        });

        if (result.status === 'approved') {
          await options.onApproved(result.tokens);
          return;
        }

        if (result.status === 'denied') {
          await options.onDenied();
          return;
        }

        if (result.status === 'expired') {
          await options.onExpired();
          return;
        }

        if (result.status === 'pending') {
          if (result.slowDown) {
            // RFC 8628: Increase interval by 5 seconds
            intervalMs += 5000;
          }
          continue;
        }
      } catch (err: unknown) {
        if (signal.aborted) return;
        logger.error({ flowId, err: (err as Error).message }, 'Error during device poll');
        await options.onError(err);
        return;
      }
    }
  }
}
