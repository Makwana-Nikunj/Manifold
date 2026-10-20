import crypto from 'node:crypto';
import { and, desc, eq, ilike, lt, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  apiKeys,
  auditLog,
  comboCandidates,
  combos,
  models,
  oauthFlows,
  providerAccounts,
  providerSettings,
  settings,
  usageEvents,
  usageSteps,
  type ApiKey,
  type Combo,
  type ComboCandidate,
  type Model,
  type NewApiKey,
  type NewCombo,
  type NewModel,
  type NewOAuthFlow,
  type NewProviderAccount,
  type NewProviderSetting,
  type NewUsageEvent,
  type NewUsageStep,
  type OAuthFlow,
  type ProviderAccount,
  type ProviderSetting,
  type UsageEvent,
  type UsageStep,
} from './schema.js';
import * as schema from './schema.js';

export type {
  ApiKey,
  Combo,
  ComboCandidate,
  Model,
  NewUsageEvent,
  NewUsageStep,
  OAuthFlow,
  ProviderAccount,
  ProviderSetting,
  UsageEvent,
  UsageStep,
};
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

  async upsert(
    db: GatewayDb,
    account: NewProviderAccount,
    audit: ConfigAuditAction,
  ): Promise<{ account: ProviderAccount; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx
        .insert(providerAccounts)
        .values(account)
        .onConflictDoUpdate({
          target: providerAccounts.id,
          set: {
            provider: account.provider,
            label: account.label,
            credentialsEnc: account.credentialsEnc,
            encKeyVersion: account.encKeyVersion,
            priority: account.priority,
            enabled: account.enabled,
            status: account.status,
            updatedAt: new Date(),
          },
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to upsert account');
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

  async delete(
    db: GatewayDb,
    id: string,
    audit: ConfigAuditAction,
  ): Promise<{ success: boolean; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx.delete(providerAccounts).where(eq(providerAccounts.id, id)).returning();
      return rows.length > 0;
    });
    return { success: result, newVersion };
  },

  async reorder(
    db: GatewayDb,
    provider: string,
    orderedIds: string[],
    audit: ConfigAuditAction,
  ): Promise<{ accounts: ProviderAccount[]; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const updatedList: ProviderAccount[] = [];
      for (let i = 0; i < orderedIds.length; i++) {
        const id = orderedIds[i];
        if (!id) continue;
        const rows = await tx
          .update(providerAccounts)
          .set({ priority: i, updatedAt: new Date() })
          .where(and(eq(providerAccounts.id, id), eq(providerAccounts.provider, provider)))
          .returning();
        if (rows[0]) {
          updatedList.push(rows[0]);
        }
      }
      return updatedList;
    });
    return { accounts: result, newVersion };
  },

  async updateStatus(
    db: GatewayDb,
    id: string,
    status: string,
    lastCheckedAt: Date = new Date(),
    extra?: {
      lastTestAt?: Date;
      lastTestStatus?: string;
      lastErrorCategory?: string;
    },
  ): Promise<ProviderAccount | null> {
    const patch: Record<string, unknown> = {
      status,
      lastCheckedAt,
      updatedAt: new Date(),
    };
    if (extra?.lastTestAt) patch['lastTestAt'] = extra.lastTestAt;
    if (extra?.lastTestStatus !== undefined) patch['lastTestStatus'] = extra.lastTestStatus;
    if (extra?.lastErrorCategory !== undefined) patch['lastErrorCategory'] = extra.lastErrorCategory;

    const rows = await db
      .update(providerAccounts)
      .set(patch)
      .where(eq(providerAccounts.id, id))
      .returning();
    return rows[0] ?? null;
  },
};

// ---------------------------------------------------------------------------
// Models Repository
// ---------------------------------------------------------------------------

export const modelsRepo = {
  async getAll(db: GatewayDb | GatewayTx): Promise<Model[]> {
    return await db.select().from(models);
  },

  async getById(db: GatewayDb | GatewayTx, id: string): Promise<Model | null> {
    const rows = await db.select().from(models).where(eq(models.id, id));
    return rows[0] ?? null;
  },

  async search(
    db: GatewayDb | GatewayTx,
    query: string,
    limit = 50,
  ): Promise<Model[]> {
    const q = `%${query.toLowerCase()}%`;
    return await db
      .select()
      .from(models)
      .where(
        or(
          sql`lower(${models.modelId}) LIKE ${q}`,
          sql`lower(${models.displayName}) LIKE ${q}`,
          sql`lower(${models.provider}) LIKE ${q}`,
        ),
      )
      .limit(limit);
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
            maxOutputTokens: model.maxOutputTokens,
            capabilities: model.capabilities,
            priceInputPerMtok: model.priceInputPerMtok,
            priceOutputPerMtok: model.priceOutputPerMtok,
            priceCurrency: model.priceCurrency,
            priceSource: model.priceSource,
            priceUpdatedAt: model.priceUpdatedAt,
            enabled: model.enabled,
            visible: model.visible ?? true,
            apiFormat: model.apiFormat ?? 'chat_completions',
            supportedEndpoints: model.supportedEndpoints ?? ['chat'],
            source: model.source,
            lastTestAt: model.lastTestAt,
            lastTestStatus: model.lastTestStatus,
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

  async update(
    db: GatewayDb,
    id: string,
    data: Partial<NewModel>,
    audit: ConfigAuditAction,
  ): Promise<{ model: Model | null; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx
        .update(models)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(models.id, id))
        .returning();
      return rows[0] ?? null;
    });
    return { model: result, newVersion };
  },

  async delete(
    db: GatewayDb,
    id: string,
    audit: ConfigAuditAction,
  ): Promise<{ success: boolean; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx.delete(models).where(eq(models.id, id)).returning();
      return rows.length > 0;
    });
    return { success: result, newVersion };
  },
};

// ---------------------------------------------------------------------------
// Provider Settings Repository (§7, §8)
// ---------------------------------------------------------------------------

export const providerSettingsRepo = {
  async get(db: GatewayDb | GatewayTx, provider: string): Promise<ProviderSetting | null> {
    const rows = await db.select().from(providerSettings).where(eq(providerSettings.provider, provider));
    return rows[0] ?? null;
  },

  async getAll(db: GatewayDb | GatewayTx): Promise<ProviderSetting[]> {
    return await db.select().from(providerSettings);
  },

  async upsert(
    db: GatewayDb,
    provider: string,
    data: Partial<NewProviderSetting>,
    audit: ConfigAuditAction,
  ): Promise<{ setting: ProviderSetting; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx
        .insert(providerSettings)
        .values({
          provider,
          autoFetchModels: data.autoFetchModels ?? false,
          autoSyncModels: data.autoSyncModels ?? false,
          autoHideFailedModels: data.autoHideFailedModels ?? false,
          noticeAck: data.noticeAck ?? null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: providerSettings.provider,
          set: {
            ...data,
            updatedAt: new Date(),
          },
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to update provider settings');
      return row;
    });
    return { setting: result, newVersion };
  },
};

// ---------------------------------------------------------------------------
// OAuth Flows Repository (short-lived, §6.2, §7)
// ---------------------------------------------------------------------------

export const oauthFlowsRepo = {
  async create(db: GatewayDb, flow: NewOAuthFlow): Promise<OAuthFlow> {
    const rows = await db.insert(oauthFlows).values(flow).returning();
    const row = rows[0];
    if (!row) throw new Error('Failed to create oauth flow record');
    return row;
  },

  async getByState(db: GatewayDb, state: string): Promise<OAuthFlow | null> {
    const rows = await db.select().from(oauthFlows).where(eq(oauthFlows.state, state));
    return rows[0] ?? null;
  },

  async delete(db: GatewayDb, state: string): Promise<boolean> {
    const rows = await db.delete(oauthFlows).where(eq(oauthFlows.state, state)).returning();
    return rows.length > 0;
  },

  async deleteExpired(db: GatewayDb): Promise<number> {
    const rows = await db.delete(oauthFlows).where(lt(oauthFlows.expiresAt, new Date())).returning();
    return rows.length;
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
  group?: string;
  weight?: number | null;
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

  async getById(db: GatewayDb | GatewayTx, id: string): Promise<ComboWithCandidates | null> {
    const rows = await db.select().from(combos).where(eq(combos.id, id));
    const combo = rows[0];
    if (!combo) return null;
    const candidates = await db
      .select()
      .from(comboCandidates)
      .where(eq(comboCandidates.comboId, id))
      .orderBy(comboCandidates.position);
    return { ...combo, candidates };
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
            strategy: comboData.strategy,
            strategyConfig: comboData.strategyConfig,
            budget: comboData.budget,
            schemaVersion: comboData.schemaVersion,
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
            group: cand.group ?? 'main',
            position: index,
            provider: cand.provider,
            modelId: cand.modelId,
            weight: cand.weight ?? null,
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

  async update(
    db: GatewayDb,
    id: string,
    data: Partial<NewCombo>,
    audit: ConfigAuditAction,
  ): Promise<{ combo: Combo | null; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx
        .update(combos)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(combos.id, id))
        .returning();
      return rows[0] ?? null;
    });
    return { combo: result, newVersion };
  },

  async delete(
    db: GatewayDb,
    id: string,
    audit: ConfigAuditAction,
  ): Promise<{ success: boolean; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx.delete(combos).where(eq(combos.id, id)).returning();
      return rows.length > 0;
    });
    return { success: result, newVersion };
  },

  async setCandidates(
    db: GatewayDb,
    comboId: string,
    candidatesData: CandidateInput[],
    audit: ConfigAuditAction,
  ): Promise<{ candidates: ComboCandidate[]; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      await tx.delete(comboCandidates).where(eq(comboCandidates.comboId, comboId));

      const insertedCandidates: ComboCandidate[] = [];
      for (const [index, cand] of candidatesData.entries()) {
        const rows = await tx
          .insert(comboCandidates)
          .values({
            id: crypto.randomUUID(),
            comboId,
            group: cand.group ?? 'main',
            position: index,
            provider: cand.provider,
            modelId: cand.modelId,
            weight: cand.weight ?? null,
            accountAllowlist: cand.accountAllowlist ?? null,
            settings: cand.settings ?? null,
          })
          .returning();
        const row = rows[0];
        if (row) {
          insertedCandidates.push(row);
        }
      }

      return insertedCandidates;
    });
    return { candidates: result, newVersion };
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

  async delete(
    db: GatewayDb,
    id: string,
    audit: ConfigAuditAction,
  ): Promise<{ success: boolean; newVersion: number }> {
    const { result, newVersion } = await withConfigTransaction(db, audit, async (tx) => {
      const rows = await tx.delete(apiKeys).where(eq(apiKeys.id, id)).returning();
      return rows.length > 0;
    });
    return { success: result, newVersion };
  },

  async touchLastUsed(db: GatewayDb, id: string): Promise<void> {
    await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, id));
  },
};

// ---------------------------------------------------------------------------
// Usage Events Repository
// ---------------------------------------------------------------------------

export interface UsageQueryParams {
  limit?: number;
  cursor?: string; // base64 URL JSON { ts: string, id: string }
  keyId?: string;
  provider?: string;
  status?: number;
  errorCategory?: string;
  comboId?: string;
  strategy?: string;
}

export interface UsageSummary {
  totalRequests: number;
  successfulRequests: number;
  errorRequests: number;
  errorRate: number;
  totalTokensIn: number;
  totalTokensOut: number;
  p50LatencyMs: number;
  p90LatencyMs: number;
  p95LatencyMs: number;
  totalCost: number;
  costCurrency: string;
  unknownCostCalls: number;
}

export interface UsageTimeseriesModelStats {
  model: string;
  provider: string;
  requests: number;
  tokens: number;
  tokensIn: number;
  tokensOut: number;
}

export interface UsageTimeseriesBucket {
  period: string;
  totalRequests: number;
  totalTokens: number;
  tokensIn: number;
  tokensOut: number;
  models: UsageTimeseriesModelStats[];
}

export interface UsageTimeseriesResult {
  granularity: 'day' | 'week' | 'month';
  buckets: UsageTimeseriesBucket[];
}

export interface UsageTimeseriesParams {
  granularity?: 'day' | 'week' | 'month';
  comboId?: string;
  strategy?: string;
  provider?: string;
}

export const usageRepo = {
  async insertBatch(db: GatewayDb, events: NewUsageEvent[]): Promise<void> {
    if (events.length === 0) return;
    await db.insert(usageEvents).values(events);
  },

  async insertStepsBatch(db: GatewayDb, steps: NewUsageStep[]): Promise<void> {
    if (steps.length === 0) return;
    await db.insert(usageSteps).values(steps);
  },

  async getStepsForEvent(db: GatewayDb, eventId: string): Promise<UsageStep[]> {
    return await db
      .select()
      .from(usageSteps)
      .where(eq(usageSteps.eventId, eventId))
      .orderBy(usageSteps.stepIndex);
  },

  async queryEvents(
    db: GatewayDb,
    params: UsageQueryParams = {},
  ): Promise<{ items: UsageEvent[]; nextCursor?: string }> {
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const conditions = [];

    if (params.keyId) {
      conditions.push(eq(usageEvents.keyId, params.keyId));
    }
    if (params.provider) {
      conditions.push(eq(usageEvents.selectedProvider, params.provider));
    }
    if (params.status !== undefined) {
      conditions.push(eq(usageEvents.status, params.status));
    }
    if (params.errorCategory) {
      conditions.push(eq(usageEvents.errorCategory, params.errorCategory));
    }
    if (params.comboId) {
      const cId = params.comboId.trim();
      const withPrefix = cId.startsWith('combo/') ? cId : `combo/${cId}`;
      const withoutPrefix = cId.startsWith('combo/') ? cId.slice(6) : cId;
      conditions.push(
        or(
          eq(usageEvents.comboId, cId),
          eq(usageEvents.comboId, withPrefix),
          eq(usageEvents.comboId, withoutPrefix),
          ilike(usageEvents.comboId, `%${cId}%`),
          eq(usageEvents.requested, cId),
          eq(usageEvents.requested, withPrefix),
          eq(usageEvents.requested, withoutPrefix),
          ilike(usageEvents.requested, `%${cId}%`),
        ),
      );
    }
    if (params.strategy) {
      conditions.push(eq(usageEvents.strategy, params.strategy));
    }

    if (params.cursor) {
      try {
        const decoded = JSON.parse(Buffer.from(params.cursor, 'base64url').toString('utf8')) as {
          ts?: string;
          id?: string;
        };
        if (decoded.ts && decoded.id) {
          const cursorTs = new Date(decoded.ts);
          const cursorId = decoded.id;
          conditions.push(
            or(
              lt(usageEvents.ts, cursorTs),
              and(eq(usageEvents.ts, cursorTs), lt(usageEvents.id, cursorId)),
            ),
          );
        }
      } catch {
        // Invalid cursor format ignored
      }
    }

    const rows = await db
      .select()
      .from(usageEvents)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(usageEvents.ts), desc(usageEvents.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;

    let nextCursor: string | undefined;
    if (hasMore && items.length > 0) {
      const last = items[items.length - 1];
      if (last) {
        nextCursor = Buffer.from(
          JSON.stringify({ ts: last.ts.toISOString(), id: last.id }),
        ).toString('base64url');
      }
    }

    return { items, nextCursor };
  },

  async querySummary(
    db: GatewayDb,
    filters?: { comboId?: string; strategy?: string },
  ): Promise<UsageSummary> {
    const whereConditions = [];
    if (filters?.comboId) {
      const cId = filters.comboId.trim();
      const withPrefix = cId.startsWith('combo/') ? cId : `combo/${cId}`;
      const withoutPrefix = cId.startsWith('combo/') ? cId.slice(6) : cId;
      const likePattern = `%${cId}%`;
      whereConditions.push(
        sql`(combo_id = ${cId} OR combo_id = ${withPrefix} OR combo_id = ${withoutPrefix} OR combo_id ILIKE ${likePattern} OR requested = ${cId} OR requested = ${withPrefix} OR requested = ${withoutPrefix} OR requested ILIKE ${likePattern})`,
      );
    }
    if (filters?.strategy) {
      whereConditions.push(sql`strategy = ${filters.strategy}`);
    }
    const whereClause =
      whereConditions.length > 0
        ? sql`WHERE ${sql.join(whereConditions, sql` AND `)}`
        : sql``;

    const res = await db.execute<{
      total: string;
      success_count: string;
      error_count: string;
      tokens_in: string;
      tokens_out: string;
      total_cost: string;
      unknown_cost_count: string;
      p50: string | null;
      p90: string | null;
      p95: string | null;
    }>(sql`
      SELECT
        COUNT(*)::text as total,
        COUNT(*) FILTER (WHERE status >= 200 AND status < 300)::text as success_count,
        COUNT(*) FILTER (WHERE status >= 400)::text as error_count,
        COALESCE(SUM(tokens_in), 0)::text as tokens_in,
        COALESCE(SUM(tokens_out), 0)::text as tokens_out,
        COALESCE(SUM(cost_amount), 0)::text as total_cost,
        COUNT(*) FILTER (WHERE cost_basis = 'unknown' OR cost_amount IS NULL)::text as unknown_cost_count,
        PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY latency_ms)::text as p50,
        PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY latency_ms)::text as p90,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms)::text as p95
      FROM usage_events
      ${whereClause}
    `);

    const row = res.rows[0];
    const total = Number(row?.total ?? 0);
    const successCount = Number(row?.success_count ?? 0);
    const errorCount = Number(row?.error_count ?? 0);
    const errorRate = total > 0 ? errorCount / total : 0;

    return {
      totalRequests: total,
      successfulRequests: successCount,
      errorRequests: errorCount,
      errorRate: Math.round(errorRate * 10000) / 10000,
      totalTokensIn: Number(row?.tokens_in ?? 0),
      totalTokensOut: Number(row?.tokens_out ?? 0),
      p50LatencyMs: Math.round(Number(row?.p50 ?? 0)),
      p90LatencyMs: Math.round(Number(row?.p90 ?? 0)),
      p95LatencyMs: Math.round(Number(row?.p95 ?? 0)),
      totalCost: Math.round(Number(row?.total_cost ?? 0) * 1e6) / 1e6,
      costCurrency: 'USD',
      unknownCostCalls: Number(row?.unknown_cost_count ?? 0),
    };
  },

  async queryTimeseries(
    db: GatewayDb,
    params: UsageTimeseriesParams = {},
  ): Promise<UsageTimeseriesResult> {
    const granularity =
      params.granularity === 'month'
        ? 'month'
        : params.granularity === 'week'
          ? 'week'
          : 'day';

    const whereConditions = [];

    if (params.provider) {
      whereConditions.push(sql`selected_provider = ${params.provider}`);
    }
    if (params.strategy) {
      whereConditions.push(sql`strategy = ${params.strategy}`);
    }
    if (params.comboId) {
      const cId = params.comboId.trim();
      const withPrefix = cId.startsWith('combo/') ? cId : `combo/${cId}`;
      const withoutPrefix = cId.startsWith('combo/') ? cId.slice(6) : cId;
      const likePattern = `%${cId}%`;
      whereConditions.push(
        sql`(combo_id = ${cId} OR combo_id = ${withPrefix} OR combo_id = ${withoutPrefix} OR combo_id ILIKE ${likePattern} OR requested = ${cId} OR requested = ${withPrefix} OR requested = ${withoutPrefix} OR requested ILIKE ${likePattern})`,
      );
    }

    const whereClause =
      whereConditions.length > 0
        ? sql`WHERE ${sql.join(whereConditions, sql` AND `)}`
        : sql``;

    const truncSql =
      granularity === 'month'
        ? sql`date_trunc('month', ts)`
        : granularity === 'week'
          ? sql`date_trunc('week', ts)`
          : sql`date_trunc('day', ts)`;

    const res = await db.execute<{
      period: Date | string;
      total_requests: string | number;
      total_tokens: string | number;
      tokens_in: string | number;
      tokens_out: string | number;
      models: any;
    }>(sql`
      WITH model_stats AS (
        SELECT
          ${truncSql} as period,
          selected_model as model,
          selected_provider as provider,
          COUNT(*)::int as requests,
          COALESCE(SUM(tokens_in + tokens_out), SUM(tokens_in), SUM(tokens_out), 0)::bigint as tokens,
          COALESCE(SUM(tokens_in), 0)::bigint as tokens_in,
          COALESCE(SUM(tokens_out), 0)::bigint as tokens_out
        FROM usage_events
        ${whereClause}
        GROUP BY period, selected_model, selected_provider
        ORDER BY period DESC, tokens DESC
      ),
      period_agg AS (
        SELECT
          period,
          SUM(requests)::int as total_requests,
          SUM(tokens)::bigint as total_tokens,
          SUM(tokens_in)::bigint as tokens_in,
          SUM(tokens_out)::bigint as tokens_out,
          COALESCE(
            json_agg(
              json_build_object(
                'model', model,
                'provider', provider,
                'requests', requests,
                'tokens', tokens,
                'tokensIn', tokens_in,
                'tokensOut', tokens_out
              )
            ) FILTER (WHERE model IS NOT NULL),
            '[]'::json
          ) as models
        FROM model_stats
        GROUP BY period
        ORDER BY period ASC
      )
      SELECT * FROM period_agg;
    `);

    const buckets: UsageTimeseriesBucket[] = res.rows.map((row) => {
      let modelsList: UsageTimeseriesModelStats[] = [];
      if (Array.isArray(row.models)) {
        modelsList = row.models;
      } else if (typeof row.models === 'string') {
        try {
          modelsList = JSON.parse(row.models);
        } catch {
          modelsList = [];
        }
      }

      return {
        period: row.period instanceof Date ? row.period.toISOString() : String(row.period),
        totalRequests: Number(row.total_requests ?? 0),
        totalTokens: Number(row.total_tokens ?? 0),
        tokensIn: Number(row.tokens_in ?? 0),
        tokensOut: Number(row.tokens_out ?? 0),
        models: modelsList,
      };
    });

    return {
      granularity,
      buckets,
    };
  },

  async deleteOlderThan(db: GatewayDb, cutoffDate: Date, batchSize = 5000): Promise<number> {
    const result = await db.execute(sql`
      DELETE FROM usage_events
      WHERE id IN (
        SELECT id FROM usage_events
        WHERE ts < ${cutoffDate}
        LIMIT ${batchSize}
      )
    `);
    return result.rowCount ?? 0;
  },
};

// ---------------------------------------------------------------------------
// Audit Log Repository
// ---------------------------------------------------------------------------

export const auditRepo = {
  async log(
    db: GatewayDb | GatewayTx,
    action: string,
    actor: string,
    targetType: string,
    targetId?: string,
    details?: Record<string, unknown>,
  ): Promise<void> {
    await db.insert(auditLog).values({
      id: crypto.randomUUID(),
      ts: new Date(),
      action,
      actor,
      targetType,
      targetId: targetId ?? null,
      details: details ?? null,
    });
  },
};
