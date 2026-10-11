import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  apiKeys,
  auditLog,
  comboCandidates,
  combos,
  models,
  providerAccounts,
  settings,
  type ApiKey,
  type Combo,
  type ComboCandidate,
  type Model,
  type NewApiKey,
  type NewCombo,
  type NewModel,
  type NewProviderAccount,
  type ProviderAccount,
} from './schema.js';
import * as schema from './schema.js';

export type { ApiKey, Combo, ComboCandidate, Model, ProviderAccount };
export type GatewayDb = NodePgDatabase<typeof schema>;
export type GatewayTx = Parameters<Parameters<GatewayDb['transaction']>[0]>[0];

export interface ConfigAuditAction {
  action: string;
  actor: string;
  targetType: string;
  targetId?: string;
  details?: Record<string, unknown>;
}

/**
 * Executes a configuration-changing mutation in a single transaction that:
 * 1. Executes the provided callback
 * 2. Increments `config_version` in the settings table
 * 3. Records an audit log entry (Rule R-6: zero secrets in details)
 *
 * Rule R-33: Transaction rollback leaves config_version unchanged.
 */
export async function withConfigTransaction<T>(
  db: GatewayDb,
  audit: ConfigAuditAction,
  callback: (tx: GatewayTx) => Promise<T>,
): Promise<{ result: T; newVersion: number }> {
  return await db.transaction(async (tx) => {
    // 1. Run the mutation
    const result = await callback(tx);

    // 2. Fetch current config_version and increment
    const existingVersionRows = await tx
      .select()
      .from(settings)
      .where(eq(settings.key, 'config_version'))
      .for('update');

    let newVersion = 1;
    const versionRow = existingVersionRows[0];
    if (versionRow) {
      const currentVal = versionRow.value as { version?: number };
      newVersion = (currentVal.version ?? 0) + 1;
      await tx
        .update(settings)
        .set({
          value: { version: newVersion },
          updatedAt: new Date(),
        })
        .where(eq(settings.key, 'config_version'));
    } else {
      await tx.insert(settings).values({
        key: 'config_version',
        value: { version: newVersion },
        updatedAt: new Date(),
      });
    }

    // 3. Record audit entry
    await tx.insert(auditLog).values({
      id: crypto.randomUUID(),
      ts: new Date(),
      action: audit.action,
      actor: audit.actor,
      targetType: audit.targetType,
      targetId: audit.targetId ?? null,
      details: audit.details ?? null,
    });

    return { result, newVersion };
  });
}

// ---------------------------------------------------------------------------
// Settings Repository
// ---------------------------------------------------------------------------

export const settingsRepo = {
  async get(db: GatewayDb | GatewayTx, key: string) {
    const rows = await db.select().from(settings).where(eq(settings.key, key));
    const row = rows[0];
    return row ? row.value : null;
  },

  async set(db: GatewayDb | GatewayTx, key: string, value: Record<string, unknown>) {
    await db
      .insert(settings)
      .values({ key, value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value, updatedAt: new Date() },
      });
  },

  async getConfigVersion(db: GatewayDb | GatewayTx): Promise<number> {
    const rows = await db.select().from(settings).where(eq(settings.key, 'config_version'));
    const row = rows[0];
    if (!row) return 0;
    const val = row.value as { version?: number };
    return val.version ?? 0;
  },

  async getEnvironment(db: GatewayDb | GatewayTx): Promise<string | null> {
    const rows = await db.select().from(settings).where(eq(settings.key, 'environment'));
    const row = rows[0];
    if (!row) return null;
    const val = row.value as { environment?: string };
    return val.environment ?? null;
  },
};

// ---------------------------------------------------------------------------
// Provider Accounts Repository
// ---------------------------------------------------------------------------

export const accountsRepo = {
  async getAll(db: GatewayDb | GatewayTx): Promise<ProviderAccount[]> {
    return await db.select().from(providerAccounts);
  },

  async getById(db: GatewayDb | GatewayTx, id: string): Promise<ProviderAccount | null> {
    const rows = await db.select().from(providerAccounts).where(eq(providerAccounts.id, id));
    return rows[0] ?? null;
  },

  async create(
    db: GatewayDb,
    account: NewProviderAccount,
    audit: ConfigAuditAction,
  ): Promise<{ account: ProviderAccount; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx.insert(providerAccounts).values(account).returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to create account');
      return row;
    });
    return { account: result, newVersion };
  },

  async update(
    db: GatewayDb,
    id: string,
    data: Partial<NewProviderAccount>,
    audit: ConfigAuditAction,
  ): Promise<{ account: ProviderAccount | null; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx
        .update(providerAccounts)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(providerAccounts.id, id))
        .returning();
      return rows[0] ?? null;
    });
    return { account: result, newVersion };
  },
};

// ---------------------------------------------------------------------------
// Models Repository
// ---------------------------------------------------------------------------

export const modelsRepo = {
  async getAll(db: GatewayDb | GatewayTx): Promise<Model[]> {
    return await db.select().from(models);
  },

  async upsert(
    db: GatewayDb,
    model: NewModel,
    audit: ConfigAuditAction,
  ): Promise<{ model: Model; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx
        .insert(models)
        .values(model)
        .onConflictDoUpdate({
          target: [models.provider, models.modelId],
          set: {
            displayName: model.displayName,
            contextLimit: model.contextLimit,
            capabilities: model.capabilities,
            enabled: model.enabled,
            source: model.source,
            updatedAt: new Date(),
          },
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to upsert model');
      return row;
    });
    return { model: result, newVersion };
  },
};

// ---------------------------------------------------------------------------
// Combos Repository
// ---------------------------------------------------------------------------

export interface ComboWithCandidates extends Combo {
  candidates: ComboCandidate[];
}

export interface CandidateInput {
  provider: string;
  modelId: string;
  accountAllowlist?: string[] | null;
  settings?: Record<string, unknown> | null;
}

export const combosRepo = {
  async getAllWithCandidates(db: GatewayDb | GatewayTx): Promise<ComboWithCandidates[]> {
    const allCombos = await db.select().from(combos);
    const allCandidates = await db.select().from(comboCandidates).orderBy(comboCandidates.position);

    const candidatesByCombo = new Map<string, ComboCandidate[]>();
    for (const cand of allCandidates) {
      const list = candidatesByCombo.get(cand.comboId) ?? [];
      list.push(cand);
      candidatesByCombo.set(cand.comboId, list);
    }

    return allCombos.map((combo) => ({
      ...combo,
      candidates: candidatesByCombo.get(combo.id) ?? [],
    }));
  },

  async upsertCombo(
    db: GatewayDb,
    comboData: NewCombo,
    candidatesData: CandidateInput[],
    audit: ConfigAuditAction,
  ): Promise<{ combo: ComboWithCandidates; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const comboRows = await tx
        .insert(combos)
        .values(comboData)
        .onConflictDoUpdate({
          target: combos.name,
          set: {
            description: comboData.description,
            enabled: comboData.enabled,
            policy: comboData.policy,
            updatedAt: new Date(),
          },
        })
        .returning();
      const savedCombo = comboRows[0];
      if (!savedCombo) throw new Error('Failed to save combo');

      // Clear existing candidates and insert new ordered candidates
      await tx.delete(comboCandidates).where(eq(comboCandidates.comboId, savedCombo.id));

      const insertedCandidates: ComboCandidate[] = [];
      for (const [index, cand] of candidatesData.entries()) {
        const rows = await tx
          .insert(comboCandidates)
          .values({
            id: crypto.randomUUID(),
            comboId: savedCombo.id,
            position: index,
            provider: cand.provider,
            modelId: cand.modelId,
            accountAllowlist: cand.accountAllowlist ?? null,
            settings: cand.settings ?? null,
          })
          .returning();
        const row = rows[0];
        if (row) {
          insertedCandidates.push(row);
        }
      }

      return {
        ...savedCombo,
        candidates: insertedCandidates,
      };
    });
    return { combo: result, newVersion };
  },
};

// ---------------------------------------------------------------------------
// API Keys Repository
// ---------------------------------------------------------------------------

export const keysRepo = {
  async getAll(db: GatewayDb | GatewayTx): Promise<ApiKey[]> {
    return await db.select().from(apiKeys);
  },

  async getById(db: GatewayDb | GatewayTx, id: string): Promise<ApiKey | null> {
    const rows = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    return rows[0] ?? null;
  },

  async create(
    db: GatewayDb,
    apiKeyData: NewApiKey,
    audit: ConfigAuditAction,
  ): Promise<{ key: ApiKey; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx.insert(apiKeys).values(apiKeyData).returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to create API key');
      return row;
    });
    return { key: result, newVersion };
  },

  async revoke(
    db: GatewayDb,
    id: string,
    audit: ConfigAuditAction,
  ): Promise<{ key: ApiKey | null; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx
        .update(apiKeys)
        .set({ revokedAt: new Date() })
        .where(eq(apiKeys.id, id))
        .returning();
      return rows[0] ?? null;
    });
    return { key: result, newVersion };
  },

  async rotate(
    db: GatewayDb,
    oldKeyId: string,
    newKeyData: NewApiKey,
    gracePeriodSeconds: number,
    audit: ConfigAuditAction,
  ): Promise<{ oldKey: ApiKey | null; newKey: ApiKey; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      // 1. Create new key
      const newKeyRows = await tx.insert(apiKeys).values(newKeyData).returning();
      const newKey = newKeyRows[0];
      if (!newKey) throw new Error('Failed to create rotated API key');

      // 2. Set expires_at or revoke old key
      let oldKey: ApiKey | null = null;
      if (gracePeriodSeconds === 0) {
        const rows = await tx
          .update(apiKeys)
          .set({ revokedAt: new Date() })
          .where(eq(apiKeys.id, oldKeyId))
          .returning();
        oldKey = rows[0] ?? null;
      } else {
        const expiresAt = new Date(Date.now() + gracePeriodSeconds * 1000);
        const rows = await tx
          .update(apiKeys)
          .set({ expiresAt })
          .where(eq(apiKeys.id, oldKeyId))
          .returning();
        oldKey = rows[0] ?? null;
      }

      return { oldKey, newKey };
    });
    return { oldKey: result.oldKey, newKey: result.newKey, newVersion };
  },

  async touchLastUsed(db: GatewayDb, id: string): Promise<void> {
    await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, id));
  },
};
