import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ErrorCode } from '@manifold/shared';
import { loadConfig } from '../src/config/index.js';
import { healthTracker } from '../src/observability/index.js';
import { buildServer } from '../src/server.js';
import {
  createSessionToken,
  defaultLockout,
  hashAdminPassword,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from '../src/services/admin-auth.js';
import { setSnapshotManager, SnapshotManager } from '../src/snapshot/index.js';

describe('Phase 5: Admin Authentication and Session Security (§6.10, §6.12, Task 5.1)', () => {
  let server: Awaited<ReturnType<typeof buildServer>>;
  const testPassword = 'super-secret-admin-pass-1234';
  let adminHash: string;

  beforeAll(async () => {
    // Generate valid Argon2id hash for the test password
    adminHash = await hashAdminPassword(testPassword);
    process.env['ADMIN_PASSWORD_HASH'] = adminHash;

    const mockManager = {
      getSnapshot: () => ({
        version: 1,
        loadedAt: new Date(),
        stale: false,
        staleSince: null,
        settings: { environment: 'dev' },
        accounts: new Map(),
        models: new Map(),
        combos: new Map(),
        apiKeys: new Map(),
      }),
      getSnapshotAgeMs: () => 100,
      refresh: async () => ({}),
      patchKeyRevoked: () => {},
      startPeriodicRefresh: () => {},
      stopPeriodicRefresh: () => {},
    } as unknown as SnapshotManager;

    setSnapshotManager(mockManager);
    healthTracker.markSnapshotLoaded();
    healthTracker.markDbSuccess();

    loadConfig();
    server = await buildServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(() => {
    defaultLockout.clearAll();
  });

  it('unit: generates and validates signed session tokens in constant time', () => {
    const secret = 'test-secret-key-at-least-32-chars-long';
    const now = 1_000_000;

    const token = createSessionToken(secret, now);
    expect(token).toContain('.');

    // Valid token verifies successfully
    const payload = verifySessionToken(token, secret, now);
    expect(payload).not.toBeNull();
    expect(payload?.authenticated).toBe(true);

    // Tampered token fails verification
    const [body, sig] = token.split('.');
    const tamperedToken = `${body}.tampered${sig?.slice(8)}`;
    expect(verifySessionToken(tamperedToken, secret, now)).toBeNull();

    // Wrong secret fails verification
    expect(verifySessionToken(token, 'different-secret-key-32-chars-long', now)).toBeNull();

    // Expired token fails verification
    const eightDaysLater = now + 8 * 24 * 3600 * 1000;
    expect(verifySessionToken(token, secret, eightDaysLater)).toBeNull();
  });

  it('logs in with correct password and sets signed session cookie', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      headers: {
        'content-type': 'application/json',
      },
      payload: {
        password: testPassword,
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{ status: string; user: { role: string } }>();
    expect(body.status).toBe('ok');
    expect(body.user.role).toBe('admin');

    // Cookie set in response
    const setCookie = response.headers['set-cookie'];
    expect(setCookie).toBeDefined();
    expect(String(setCookie)).toContain(SESSION_COOKIE_NAME);
    expect(String(setCookie)).toContain('HttpOnly');
    expect(String(setCookie)).toContain('SameSite=Strict');
  });

  it('rejects incorrect password with 401 invalid_admin_credentials', async () => {
    const response = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      headers: {
        'content-type': 'application/json',
      },
      payload: {
        password: 'wrong-password',
      },
    });

    expect(response.statusCode).toBe(401);
    const body = response.json<{ error: { code: string; message: string } }>();
    expect(body.error.code).toBe(ErrorCode.INVALID_ADMIN_CREDENTIALS);
  });

  it('enforces progressive lockout after 5 consecutive failures (§6.10)', async () => {
    // 4 failed attempts: not yet locked out
    for (let i = 0; i < 4; i++) {
      const res = await server.inject({
        method: 'POST',
        url: '/api/admin/login',
        headers: { 'content-type': 'application/json' },
        payload: { password: 'wrong-password' },
      });
      expect(res.statusCode).toBe(401);
    }

    // 5th failed attempt: triggers lockout
    const fifthRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      headers: { 'content-type': 'application/json' },
      payload: { password: 'wrong-password' },
    });
    expect(fifthRes.statusCode).toBe(429);
    expect(fifthRes.headers['retry-after']).toBeDefined();
    const fifthBody = fifthRes.json<{ error: { code: string } }>();
    expect(fifthBody.error.code).toBe(ErrorCode.RATE_LIMITED);

    // 6th attempt even with correct password is blocked while locked out
    const lockedRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      headers: { 'content-type': 'application/json' },
      payload: { password: testPassword },
    });
    expect(lockedRes.statusCode).toBe(429);
    expect(lockedRes.headers['retry-after']).toBeDefined();
  });

  it('GET /api/admin/me returns 401 when unauthenticated and 200 with valid session', async () => {
    // 1. Unauthenticated request -> 401
    const unauthRes = await server.inject({
      method: 'GET',
      url: '/api/admin/me',
    });
    expect(unauthRes.statusCode).toBe(401);

    // 2. Log in to get session cookie
    const loginRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      headers: { 'content-type': 'application/json' },
      payload: { password: testPassword },
    });
    expect(loginRes.statusCode).toBe(200);

    const cookies = loginRes.cookies;
    const sessionCookie = cookies.find((c) => c.name === SESSION_COOKIE_NAME);
    expect(sessionCookie).toBeDefined();

    // 3. Authenticated request with cookie -> 200
    const authRes = await server.inject({
      method: 'GET',
      url: '/api/admin/me',
      cookies: {
        [SESSION_COOKIE_NAME]: sessionCookie!.value,
      },
    });
    expect(authRes.statusCode).toBe(200);
    const body = authRes.json<{ authenticated: boolean; role: string }>();
    expect(body.authenticated).toBe(true);
    expect(body.role).toBe('admin');
  });

  it('POST /api/admin/logout clears session cookie', async () => {
    const logoutRes = await server.inject({
      method: 'POST',
      url: '/api/admin/logout',
    });
    expect(logoutRes.statusCode).toBe(200);
    const setCookie = logoutRes.headers['set-cookie'];
    expect(String(setCookie)).toContain(`${SESSION_COOKIE_NAME}=;`);
  });
});
