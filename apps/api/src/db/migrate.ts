import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

import { loadConfig } from '../config/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Run database migrations using the direct database connection URL.
 * §8.2 Task 2.16 & §9.2:
 * Migrations use the direct connection URL (DATABASE_URL_DIRECT) to avoid pooler limitations,
 * and run as a separate explicit step before application startup.
 */
export async function runMigrations(connectionString?: string): Promise<void> {
  let url = connectionString ?? process.env['DATABASE_URL_DIRECT'] ?? process.env['DATABASE_URL'];

  if (!url) {
    try {
      const config = loadConfig();
      url = config.DATABASE_URL_DIRECT ?? config.DATABASE_URL;
    } catch {
      // Ignore if loadConfig fails to throw below
    }
  }

  if (!url) {
    throw new Error(
      'No database URL provided for migrations. Set DATABASE_URL_DIRECT or DATABASE_URL.',
    );
  }

  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 10000,
  });

  await client.connect();
  try {
    const db = drizzle(client);
    const migrationsFolder = join(__dirname, '../../drizzle');
    process.stdout.write(`Applying migrations from ${migrationsFolder}...\n`);
    await migrate(db, { migrationsFolder });
    process.stdout.write('Migrations applied successfully.\n');
  } finally {
    await client.end();
  }
}

// Support direct script execution
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Migration failed: ${msg}\n`);
      process.exit(1);
    });
}
