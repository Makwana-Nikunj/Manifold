import type { AppEnv } from '@manifold/shared';
import { settingsRepo, type GatewayDb } from '../db/repositories.js';

export type EnvironmentCheckResult =
  { status: 'ok' } | { status: 'bootstrap_required'; reason: string };

/**
 * Validates that the database environment matches the application environment.
 *
 * Rules (§6.16 & Task 2.15):
 * 1. If database is reachable but not bootstrapped (settings.environment missing),
 *    remain not-ready with status 'bootstrap_required'.
 * 2. If settings.environment differs from APP_ENV, throw a fatal error immediately
 *    and refuse to start.
 */
export async function verifyEnvironment(
  db: GatewayDb,
  expectedEnv: AppEnv,
): Promise<EnvironmentCheckResult> {
  const recordedEnv = await settingsRepo.getEnvironment(db);

  if (!recordedEnv) {
    return {
      status: 'bootstrap_required',
      reason: 'Database is reachable but not bootstrapped. Run bootstrap script.',
    };
  }

  if (recordedEnv !== expectedEnv) {
    throw new Error(
      `FATAL: Environment mismatch! Database is recorded as "${recordedEnv}", but application APP_ENV is "${expectedEnv}". Startup aborted to prevent cross-environment contamination.`,
    );
  }

  return { status: 'ok' };
}
