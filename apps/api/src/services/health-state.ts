/**
 * In-Memory Health & Cooldown State (§6.5, §6.7, §6.9, Task 4.6).
 *
 * Tracks per-account health and cooldowns across inference attempts:
 * - 429 rate limited: honors Retry-After, or 30s exponential backoff up to 10m with jitter.
 * - 5xx / timeout / network reset / malformed stream: 5s growing to 5m after consecutive failures.
 * - 401/403: marks 'auth_failed' until credentials are edited or re-tested.
 * - Half-open probe: when cooldown timestamp expires, allows one request through.
 */

export interface AccountHealth {
  status: 'healthy' | 'rate_limited' | 'auth_failed' | 'unavailable' | 'disabled';
  consecutiveFailures: number;
  cooldownUntil: number; // Unix timestamp ms
  lastFailureCategory?: string;
  lastFailureAt?: number;
  retryAfterSeconds?: number;
  halfOpenInFlight?: boolean;
}

export interface HealthStateOptions {
  now?: () => number;
  random?: () => number;
}

export class HealthState {
  private readonly accounts = new Map<string, AccountHealth>();
  private readonly modelCooldowns = new Map<string, number>(); // "${accountId}::${modelId}" -> cooldownUntil ms
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(options?: HealthStateOptions) {
    this.now = options?.now ?? (() => Date.now());
    this.random = options?.random ?? (() => Math.random());
  }

  /**
   * Returns current health info for an account.
   */
  public get(accountId: string): AccountHealth {
    let health = this.accounts.get(accountId);
    if (!health) {
      health = {
        status: 'healthy',
        consecutiveFailures: 0,
        cooldownUntil: 0,
      };
      this.accounts.set(accountId, health);
    }
    return health;
  }

  /**
   * Checks if an account (and optionally specific model on that account) is eligible to serve a request.
   * (§6.13, §9.4): If preset rateLimitScope is account_model, rate limits can be model-isolated.
   * Auth failures and connection failures always cool the entire account.
   */
  public isAvailable(accountId: string, currentTime = this.now(), modelId?: string): boolean {
    const health = this.get(accountId);

    if (health.status === 'disabled' || health.status === 'auth_failed') {
      return false;
    }

    if (health.cooldownUntil > currentTime) {
      return false;
    }

    if (modelId) {
      const modelExpiry = this.modelCooldowns.get(`${accountId}::${modelId}`);
      if (modelExpiry && modelExpiry > currentTime) {
        return false;
      }
    }

    return true;
  }

  /**
   * Marks account as successfully serving an attempt. Resets failure counters and cooldowns.
   */
  public recordSuccess(accountId: string, modelId?: string): void {
    const health = this.get(accountId);
    health.status = 'healthy';
    health.consecutiveFailures = 0;
    health.cooldownUntil = 0;
    health.halfOpenInFlight = false;
    health.retryAfterSeconds = undefined;

    if (modelId) {
      this.modelCooldowns.delete(`${accountId}::${modelId}`);
    }
  }

  /**
   * Records a 429 rate limit failure (§6.7, §6.13, §9.4).
   * Honors upstream Retry-After if provided, else 30s growing exponentially up to 10 min with jitter.
   * If modelId is provided (account_model scope), sets cooldown on (accountId, modelId).
   */
  public recordRateLimit(
    accountId: string,
    retryAfterSeconds?: number,
    currentTime = this.now(),
    modelId?: string,
  ): void {
    const health = this.get(accountId);
    health.status = 'rate_limited';
    health.consecutiveFailures++;
    health.lastFailureCategory = 'rate_limited';
    health.lastFailureAt = currentTime;
    health.halfOpenInFlight = false;

    let cooldownUntil: number;
    if (retryAfterSeconds && retryAfterSeconds > 0) {
      health.retryAfterSeconds = retryAfterSeconds;
      cooldownUntil = currentTime + retryAfterSeconds * 1000;
    } else {
      // 30s * 2^(failures - 1), capped at 600s (10 min)
      const baseSeconds = Math.min(
        600,
        30 * Math.pow(2, Math.max(0, health.consecutiveFailures - 1)),
      );
      // Jitter up to 20%
      const jitter = baseSeconds * 0.2 * this.random();
      const cooldownSec = baseSeconds + jitter;
      health.retryAfterSeconds = Math.ceil(cooldownSec);
      cooldownUntil = currentTime + cooldownSec * 1000;
    }

    if (modelId) {
      this.modelCooldowns.set(`${accountId}::${modelId}`, cooldownUntil);
    } else {
      health.cooldownUntil = cooldownUntil;
    }
  }

  /**
   * Records general failure (5xx, timeout, connect reset, malformed stream).
   * 5s growing to 5 min after consecutive failures.
   * Rule R-44: Auth and connection failures always cool the entire account.
   */
  public recordFailure(accountId: string, category: string, currentTime = this.now()): void {
    const health = this.get(accountId);
    health.consecutiveFailures++;
    health.lastFailureCategory = category;
    health.lastFailureAt = currentTime;
    health.halfOpenInFlight = false;

    if (category === 'auth_failed') {
      health.status = 'auth_failed';
      health.cooldownUntil = Infinity;
      return;
    }

    health.status = 'unavailable';

    // 5s for first 2 failures, up to 300s (5 min) for 3+ consecutive failures
    let cooldownSec = 5;
    if (health.consecutiveFailures >= 3) {
      cooldownSec = Math.min(300, 30 * Math.pow(2, health.consecutiveFailures - 3));
    }
    const jitter = cooldownSec * 0.2 * this.random();
    health.cooldownUntil = currentTime + (cooldownSec + jitter) * 1000;
  }

  /**
   * Returns remaining cooldown in milliseconds for an account (0 if ready).
   */
  public getCooldownRemainingMs(
    accountId: string,
    currentTime = this.now(),
    modelId?: string,
  ): number {
    const health = this.get(accountId);
    let remaining = 0;
    if (health.cooldownUntil > currentTime) {
      remaining = health.cooldownUntil - currentTime;
    }

    if (modelId) {
      const modelExpiry = this.modelCooldowns.get(`${accountId}::${modelId}`);
      if (modelExpiry && modelExpiry > currentTime) {
        remaining = Math.max(remaining, modelExpiry - currentTime);
      }
    }

    return remaining;
  }

  /**
   * Returns the soonest cooldown expiry among accounts, in seconds (for 429 Retry-After response header).
   */
  public getSoonestCooldownExpirySeconds(
    accountIds: string[],
    currentTime = this.now(),
    modelId?: string,
  ): number {
    let soonestMs = Infinity;
    for (const accId of accountIds) {
      const remaining = this.getCooldownRemainingMs(accId, currentTime, modelId);
      if (remaining > 0 && remaining < soonestMs) {
        soonestMs = remaining;
      }
    }
    if (soonestMs === Infinity || soonestMs <= 0) {
      return 30; // fallback default
    }
    return Math.ceil(soonestMs / 1000);
  }

  /**
   * Clears state for testing or re-initialization.
   */
  public reset(): void {
    this.accounts.clear();
    this.modelCooldowns.clear();
  }
}

export const defaultHealthState = new HealthState();
