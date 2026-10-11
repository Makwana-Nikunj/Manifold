import { describe, expect, it } from 'vitest';
import { HealthState } from '../src/services/health-state.js';

describe('HealthState & Cooldowns (§6.5, §6.7, Task 4.6)', () => {
  it('initial state is healthy and available', () => {
    const fakeTime = 1000;
    const health = new HealthState({ now: () => fakeTime });

    expect(health.isAvailable('acc_1')).toBe(true);
    expect(health.get('acc_1').status).toBe('healthy');
  });

  it('records 429 with explicit Retry-After and enforces cooldown', () => {
    let fakeTime = 10000;
    const health = new HealthState({ now: () => fakeTime });

    health.recordRateLimit('acc_1', 45, fakeTime);

    expect(health.isAvailable('acc_1', fakeTime)).toBe(false);
    expect(health.get('acc_1').status).toBe('rate_limited');
    expect(health.getCooldownRemainingMs('acc_1', fakeTime)).toBe(45000);

    // After 44 seconds: still in cooldown
    fakeTime += 44000;
    expect(health.isAvailable('acc_1', fakeTime)).toBe(false);

    // After 45 seconds: cooldown expired, available
    fakeTime += 1000;
    expect(health.isAvailable('acc_1', fakeTime)).toBe(true);
  });

  it('records exponential backoff on repeated 429 without Retry-After', () => {
    const fakeTime = 10000;
    const health = new HealthState({ now: () => fakeTime, random: () => 0 }); // 0 jitter for deterministic math

    // 1st 429: 30s base
    health.recordRateLimit('acc_1', undefined, fakeTime);
    expect(health.getCooldownRemainingMs('acc_1', fakeTime)).toBe(30000);

    // 2nd 429: 60s base
    health.recordRateLimit('acc_1', undefined, fakeTime);
    expect(health.getCooldownRemainingMs('acc_1', fakeTime)).toBe(60000);

    // 3rd 429: 120s base
    health.recordRateLimit('acc_1', undefined, fakeTime);
    expect(health.getCooldownRemainingMs('acc_1', fakeTime)).toBe(120000);
  });

  it('marks auth_failed permanently until reset', () => {
    let fakeTime = 10000;
    const health = new HealthState({ now: () => fakeTime });

    health.recordFailure('acc_1', 'auth_failed', fakeTime);
    expect(health.get('acc_1').status).toBe('auth_failed');
    expect(health.isAvailable('acc_1', fakeTime)).toBe(false);

    // Even far in the future
    fakeTime += 10000000;
    expect(health.isAvailable('acc_1', fakeTime)).toBe(false);
  });

  it('recordSuccess clears cooldown and resets failure counters', () => {
    const fakeTime = 10000;
    const health = new HealthState({ now: () => fakeTime });

    health.recordRateLimit('acc_1', 60, fakeTime);
    expect(health.isAvailable('acc_1', fakeTime)).toBe(false);

    health.recordSuccess('acc_1');
    expect(health.isAvailable('acc_1', fakeTime)).toBe(true);
    expect(health.get('acc_1').status).toBe('healthy');
    expect(health.get('acc_1').consecutiveFailures).toBe(0);
  });

  it('calculates soonest cooldown expiry seconds', () => {
    const fakeTime = 10000;
    const health = new HealthState({ now: () => fakeTime });

    health.recordRateLimit('acc_1', 50, fakeTime);
    health.recordRateLimit('acc_2', 20, fakeTime);

    const soonest = health.getSoonestCooldownExpirySeconds(['acc_1', 'acc_2'], fakeTime);
    expect(soonest).toBe(20);
  });
});
