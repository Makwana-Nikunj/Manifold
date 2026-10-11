import { sql } from 'drizzle-orm';
import type { GatewayDb } from '../db/client.js';
import { logger } from '../observability/index.js';
import type { BudgetLedger } from './budget-ledger.js';

/**
 * Boot-time hydration for windowed budgets (§6.5, Task 11.3).
 * Runs one SQL aggregate query over persisted usage_events to initialize in-memory windows.
 *
 * NOTE: Documented as approximate: If events were dropped by the in-memory ring buffer,
 * or if sliding windows have custom durations, hydration uses the persisted events
 * in the last 24 hours as a safe baseline to prevent zeroing windowed budgets on restart.
 */
export async function hydrateBudgetLedger(
  db: GatewayDb,
  ledger: BudgetLedger,
): Promise<{ hydratedCount: number }> {
  try {
    const res = await db.execute<{
      combo_id: string;
      total_cost: string;
      total_tokens: string;
      oldest_ts: string | null;
    }>(sql`
      SELECT
        combo_id,
        COALESCE(SUM(cost_amount), 0)::text as total_cost,
        COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0)::text as total_tokens,
        MIN(ts)::text as oldest_ts
      FROM usage_events
      WHERE combo_id IS NOT NULL
        AND ts >= NOW() - INTERVAL '24 hours'
      GROUP BY combo_id
    `);

    let count = 0;
    for (const row of res.rows) {
      if (!row.combo_id) continue;
      const spentCost = Number(row.total_cost);
      const spentTokens = Number(row.total_tokens);
      const oldestTs = row.oldest_ts ? new Date(row.oldest_ts) : null;

      ledger.hydrate(row.combo_id, {
        spentCost,
        spentTokens,
        oldestTs,
      });
      count++;
    }

    logger.info({ count }, 'Hydrated in-memory budget ledger from persisted usage_events');
    return { hydratedCount: count };
  } catch (err) {
    logger.warn({ err }, 'Failed to hydrate budget ledger from database; continuing with clean in-memory state');
    return { hydratedCount: 0 };
  }
}
