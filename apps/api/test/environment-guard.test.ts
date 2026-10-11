import { describe, expect, it, vi } from 'vitest';
import { settingsRepo, type GatewayDb } from '../src/db/repositories.js';
import { verifyEnvironment } from '../src/services/environment-guard.js';

describe('Environment Guard', () => {
  it('returns bootstrap_required when environment is not set in database', async () => {
    vi.spyOn(settingsRepo, 'getEnvironment').mockResolvedValue(null);

    const result = await verifyEnvironment({} as unknown as GatewayDb, 'dev');
    expect(result.status).toBe('bootstrap_required');
  });

  it('returns ok when database environment matches application environment', async () => {
    vi.spyOn(settingsRepo, 'getEnvironment').mockResolvedValue('dev');

    const result = await verifyEnvironment({} as unknown as GatewayDb, 'dev');
    expect(result.status).toBe('ok');
  });

  it('throws fatal error when database environment differs from application environment', async () => {
    vi.spyOn(settingsRepo, 'getEnvironment').mockResolvedValue('prod');

    await expect(verifyEnvironment({} as unknown as GatewayDb, 'dev')).rejects.toThrow(
      /FATAL: Environment mismatch!/,
    );
  });
});
