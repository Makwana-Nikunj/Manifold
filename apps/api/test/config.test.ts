import { describe, it, expect } from 'vitest';
import { EnvironmentConfigSchema } from '@manifold/shared';

describe('EnvironmentConfigSchema', () => {
  const validEnv = {
    NODE_ENV: 'test',
    APP_ENV: 'dev',
    PORT: '3000',
    PUBLIC_ORIGIN: 'http://localhost:3000',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/manifold_dev',
    DATABASE_URL_DIRECT: 'postgres://user:pass@localhost:5432/manifold_dev',
    ENC_KEYS: '{"v1":"DEV_ONLY_REPLACE_ME_base64_32_bytes=="}',
    ENC_CURRENT_VERSION: 'v1',
    SESSION_SECRET: '12345678901234567890123456789012',
    ADMIN_PASSWORD_HASH: '$argon2id$v=19$m=65536,t=3,p=4$REPLACE_ME',
    MAX_UPSTREAM_CONCURRENCY: '32',
    USAGE_RETENTION_DAYS: '30',
  };

  it('validates a correct environment configuration', () => {
    const result = EnvironmentConfigSchema.safeParse(validEnv);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.APP_ENV).toBe('dev');
      expect(result.data.PORT).toBe(3000);
      expect(result.data.MAX_UPSTREAM_CONCURRENCY).toBe(32);
      expect(result.data.SNAPSHOT_REFRESH_INTERVAL_MS).toBe(3_600_000);
      expect(result.data.USAGE_FLUSH_INTERVAL_MS).toBe(0);
      expect(result.data.USAGE_FLUSH_BATCH_SIZE).toBe(40);
    }
  });

  it('allows overriding SNAPSHOT_REFRESH_INTERVAL_MS including 0 to disable', () => {
    const disabled = EnvironmentConfigSchema.safeParse({
      ...validEnv,
      SNAPSHOT_REFRESH_INTERVAL_MS: '0',
    });
    expect(disabled.success).toBe(true);
    if (disabled.success) {
      expect(disabled.data.SNAPSHOT_REFRESH_INTERVAL_MS).toBe(0);
    }
  });

  it('rejects missing required environment variables without leaking values', () => {
    const result = EnvironmentConfigSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join('.'));
      expect(paths).toContain('APP_ENV');
      expect(paths).toContain('PUBLIC_ORIGIN');
      expect(paths).toContain('DATABASE_URL');
      expect(paths).toContain('ENC_KEYS');
      expect(paths).toContain('SESSION_SECRET');
      expect(paths).toContain('ADMIN_PASSWORD_HASH');
    }
  });

  it('rejects invalid APP_ENV values', () => {
    const result = EnvironmentConfigSchema.safeParse({
      ...validEnv,
      APP_ENV: 'staging',
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid PUBLIC_ORIGIN (non-URL)', () => {
    const result = EnvironmentConfigSchema.safeParse({
      ...validEnv,
      PUBLIC_ORIGIN: 'not-a-valid-url',
    });
    expect(result.success).toBe(false);
  });

  it('rejects short SESSION_SECRET (< 32 chars)', () => {
    const result = EnvironmentConfigSchema.safeParse({
      ...validEnv,
      SESSION_SECRET: 'too-short',
    });
    expect(result.success).toBe(false);
  });

  it('coerces port number string and rejects out-of-range port', () => {
    const validPort = EnvironmentConfigSchema.safeParse({
      ...validEnv,
      PORT: '8080',
    });
    expect(validPort.success).toBe(true);
    if (validPort.success) {
      expect(validPort.data.PORT).toBe(8080);
    }

    const invalidPort = EnvironmentConfigSchema.safeParse({
      ...validEnv,
      PORT: '999999',
    });
    expect(invalidPort.success).toBe(false);
  });
});
