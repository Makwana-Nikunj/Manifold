/**
 * Environment configuration — the ONLY module that reads process.env.
 * Validates all variables with Zod at startup and exits with a clear,
 * secret-free message on failure.
 *
 * Rule R-9: No ad-hoc environment access elsewhere.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { EnvironmentConfigSchema, type EnvironmentConfig } from '@manifold/shared';

let _config: EnvironmentConfig | null = null;

/**
 * Attempt to load local environment file in non-production environments.
 */
function tryLoadLocalEnv(): void {
  if (process.env['NODE_ENV'] === 'production') {
    return;
  }

  const candidates = [
    resolve(process.cwd(), '.env.development'),
    resolve(process.cwd(), '../.env.development'),
    resolve(process.cwd(), '../../.env.development'),
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../.env'),
    resolve(process.cwd(), '../../.env'),
  ];

  for (const path of candidates) {
    if (existsSync(path)) {
      try {
        process.loadEnvFile(path);
        break;
      } catch {
        // Continue to next candidate
      }
    }
  }
}

/**
 * Parse and validate environment variables. Call once at startup.
 * Exits the process with a clear message if validation fails.
 */
export function loadConfig(): EnvironmentConfig {
  tryLoadLocalEnv();

  const result = EnvironmentConfigSchema.safeParse(process.env);

  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
    );

    // Never log the actual values — only the variable names and validation errors
    const message = [
      'FATAL: Invalid environment configuration:',
      ...issues,
      '',
      'Fix the environment variables and restart.',
    ].join('\n');

    // Use stderr directly to avoid pino (which may not be initialized yet)
    process.stderr.write(message + '\n');
    process.exit(1);
  }

  _config = result.data;
  return _config;
}

/**
 * Get the validated config. Throws if loadConfig() hasn't been called.
 */
export function getConfig(): EnvironmentConfig {
  if (!_config) {
    throw new Error('Config not loaded. Call loadConfig() at startup.');
  }
  return _config;
}
