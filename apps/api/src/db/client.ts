import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { EnvironmentConfig } from '@manifold/shared';
import * as schema from './schema.js';

const { Pool } = pg;

export type GatewayDb = NodePgDatabase<typeof schema>;

let _pool: pg.Pool | null = null;
let _db: GatewayDb | null = null;

export interface DbInitOptions {
  config: EnvironmentConfig;
  connectionString?: string;
  maxConnections?: number;
  connectionTimeoutMs?: number;
  statementTimeoutMs?: number;
}

/**
 * Initialize the database pool and Drizzle client.
 * Non-destructive startup: never drops or alters tables on initialization.
 */
export function initDb(options: DbInitOptions): { db: GatewayDb; pool: pg.Pool } {
  if (_db && _pool) {
    return { db: _db, pool: _pool };
  }

  const connectionString = options.connectionString ?? options.config.DATABASE_URL;
  const max = options.maxConnections ?? 5;
  const connectionTimeoutMillis = options.connectionTimeoutMs ?? 5000;
  const statementTimeoutMs = options.statementTimeoutMs ?? 5000;

  _pool = new Pool({
    connectionString,
    max,
    connectionTimeoutMillis,
    idleTimeoutMillis: 10000,
    statement_timeout: statementTimeoutMs,
  });

  // Handle idle pool client errors to avoid unhandled rejections
  _pool.on('error', (err) => {
    // Logged through normal health / error reporting channels
    process.stderr.write(`[db-pool-error] ${err.message}\n`);
  });

  _db = drizzle(_pool, { schema });
  return { db: _db, pool: _pool };
}

/**
 * Get active database client. Throws if initDb() has not been called.
 */
export function getDb(): GatewayDb {
  if (!_db) {
    throw new Error('Database not initialized. Call initDb() before accessing getDb().');
  }
  return _db;
}

/**
 * Get active connection pool.
 */
export function getDbPool(): pg.Pool {
  if (!_pool) {
    throw new Error('Database pool not initialized. Call initDb() before accessing getDbPool().');
  }
  return _pool;
}

/**
 * Perform a lightweight DB probe (SELECT 1) to test database reachability.
 */
export async function checkDbHealth(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  if (!_pool) {
    return { ok: false, latencyMs: 0, error: 'Database pool not initialized' };
  }

  const start = Date.now();
  try {
    const client = await _pool.connect();
    try {
      await client.query('SELECT 1');
      const latencyMs = Date.now() - start;
      return { ok: true, latencyMs };
    } finally {
      client.release();
    }
  } catch (err) {
    const latencyMs = Date.now() - start;
    return { ok: false, latencyMs, error: (err as Error).message };
  }
}

/**
 * Gracefully close the database pool.
 */
export async function closeDb(): Promise<void> {
  if (_pool) {
    await _pool.end();
    _pool = null;
    _db = null;
  }
}
