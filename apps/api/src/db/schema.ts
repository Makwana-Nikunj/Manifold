import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { ModelCapabilities } from '@manifold/shared';

/**
 * Custom bytea column mapping to Node.js Buffer.
 * Safely handles both raw Buffers and pg hex-string representations (\x...).
 */
export const bytea = customType<{ data: Buffer; driverData: Buffer | string }>({
  dataType() {
    return 'bytea';
  },
  toDriver(val: Buffer): Buffer {
    return val;
  },
  fromDriver(val: unknown): Buffer {
    if (Buffer.isBuffer(val)) {
      return val;
    }
    if (typeof val === 'string') {
      if (val.startsWith('\\x')) {
        return Buffer.from(val.slice(2), 'hex');
      }
      return Buffer.from(val, 'hex');
    }
    return Buffer.from(val as ArrayBuffer);
  },
});

// ---------------------------------------------------------------------------
// 1. Provider Accounts
// ---------------------------------------------------------------------------

export const providerAccounts = pgTable(
  'provider_accounts',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    label: text('label').notNull(),
    credentialsEnc: bytea('credentials_enc').notNull(),
    encKeyVersion: text('enc_key_version').notNull(),
    priority: integer('priority').default(0).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    status: text('status').default('active').notNull(),
    authType: text('auth_type').default('api_key').notNull(),
    oauthMeta: jsonb('oauth_meta').$type<Record<string, unknown> | null>(),
    maskedIdentity: text('masked_identity'),
    credRev: integer('cred_rev').default(0).notNull(),
    oauthSubjectHash: text('oauth_subject_hash'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    lastTestAt: timestamp('last_test_at', { withTimezone: true }),
    lastTestStatus: text('last_test_status'),
    lastErrorCategory: text('last_error_category'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('provider_accounts_provider_idx').on(table.provider),
    index('provider_accounts_enabled_idx').on(table.enabled),
    uniqueIndex('provider_accounts_oauth_subject_idx')
      .on(table.provider, table.oauthSubjectHash)
      .where(sql`${table.oauthSubjectHash} IS NOT NULL`),
  ],
);

export type ProviderAccount = typeof providerAccounts.$inferSelect;
export type NewProviderAccount = typeof providerAccounts.$inferInsert;

// ---------------------------------------------------------------------------
// 2. Models
// ---------------------------------------------------------------------------

export const models = pgTable(
  'models',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    modelId: text('model_id').notNull(),
    displayName: text('display_name').notNull(),
    contextLimit: integer('context_limit'),
    maxOutputTokens: integer('max_output_tokens'),
    capabilities: jsonb('capabilities').$type<ModelCapabilities>().notNull(),
    priceInputPerMtok: doublePrecision('price_input_per_mtok'),
    priceOutputPerMtok: doublePrecision('price_output_per_mtok'),
    priceCurrency: text('price_currency').default('USD').notNull(),
    priceSource: text('price_source'),
    priceUpdatedAt: timestamp('price_updated_at', { withTimezone: true }),
    enabled: boolean('enabled').default(true).notNull(),
    visible: boolean('visible').default(true).notNull(),
    apiFormat: text('api_format').default('chat_completions').notNull(),
    supportedEndpoints: jsonb('supported_endpoints').$type<string[]>().default(['chat']).notNull(),
    source: text('source').default('manual').notNull(),
    lastTestAt: timestamp('last_test_at', { withTimezone: true }),
    lastTestStatus: text('last_test_status'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('models_provider_model_id_idx').on(table.provider, table.modelId),
    index('models_enabled_idx').on(table.enabled),
  ],
);

export type Model = typeof models.$inferSelect;
export type NewModel = typeof models.$inferInsert;

// ---------------------------------------------------------------------------
// 2b. Provider Settings (§7, §8)
// ---------------------------------------------------------------------------

export const providerSettings = pgTable('provider_settings', {
  provider: text('provider').primaryKey(),
  autoFetchModels: boolean('auto_fetch_models').default(false).notNull(),
  autoSyncModels: boolean('auto_sync_models').default(false).notNull(),
  autoHideFailedModels: boolean('auto_hide_failed_models').default(false).notNull(),
  noticeAck: jsonb('notice_ack').$type<Record<string, boolean> | null>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export type ProviderSetting = typeof providerSettings.$inferSelect;
export type NewProviderSetting = typeof providerSettings.$inferInsert;

// ---------------------------------------------------------------------------
// 2c. OAuth Flows (short-lived, §6.2, §7)
// ---------------------------------------------------------------------------

export const oauthFlows = pgTable(
  'oauth_flows',
  {
    id: text('id').primaryKey(),
    flowType: text('flow_type').default('pkce').notNull(),
    preset: text('preset').notNull(),
    state: text('state'), // Kept nullable for backward compatibility
    stateHash: text('state_hash'),
    pkceVerifierEnc: text('pkce_verifier_enc'),
    sessionId: text('session_id').notNull(),
    accountId: text('account_id'),
    status: text('status').default('pending').notNull(),
    userCode: text('user_code'),
    verificationUri: text('verification_uri'),
    intervalS: integer('interval_s'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (table) => [
    index('oauth_flows_expires_at_idx').on(table.expiresAt),
    index('oauth_flows_status_idx').on(table.status),
    index('oauth_flows_state_hash_idx').on(table.stateHash),
    index('oauth_flows_session_idx').on(table.sessionId),
  ],
);

export type OAuthFlow = typeof oauthFlows.$inferSelect;
export type NewOAuthFlow = typeof oauthFlows.$inferInsert;

// ---------------------------------------------------------------------------
// 3. Combos
// ---------------------------------------------------------------------------

export interface ComboPolicy {
  maxAttempts: number;
  deadlineMs: number;
  ttftTimeoutMs: number;
  allowFallback: boolean;
  requiredCapabilities: string[];
  allowUnknownCapabilities: boolean;
}

export const combos = pgTable(
  'combos',
  {
    id: text('id').primaryKey(),
    name: text('name').unique().notNull(),
    description: text('description'),
    enabled: boolean('enabled').default(true).notNull(),
    strategy: text('strategy').default('fallback').notNull(),
    strategyConfig: jsonb('strategy_config').$type<Record<string, unknown> | null>(),
    budget: jsonb('budget').$type<Record<string, unknown> | null>(),
    schemaVersion: integer('schema_version').default(1).notNull(),
    policy: jsonb('policy').$type<ComboPolicy>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('combos_enabled_idx').on(table.enabled)],
);

export type Combo = typeof combos.$inferSelect;
export type NewCombo = typeof combos.$inferInsert;

// ---------------------------------------------------------------------------
// 4. Combo Candidates
// ---------------------------------------------------------------------------

export const comboCandidates = pgTable(
  'combo_candidates',
  {
    id: text('id').primaryKey(),
    comboId: text('combo_id')
      .notNull()
      .references(() => combos.id, { onDelete: 'cascade' }),
    group: text('group').default('main').notNull(),
    position: integer('position').notNull(),
    provider: text('provider').notNull(),
    modelId: text('model_id').notNull(),
    weight: integer('weight'),
    accountAllowlist: jsonb('account_allowlist').$type<string[] | null>(),
    settings: jsonb('settings').$type<Record<string, unknown> | null>(),
  },
  (table) => [
    uniqueIndex('combo_candidates_combo_group_pos_idx').on(
      table.comboId,
      table.group,
      table.position,
    ),
    index('combo_candidates_combo_id_idx').on(table.comboId),
  ],
);

export type ComboCandidate = typeof comboCandidates.$inferSelect;
export type NewComboCandidate = typeof comboCandidates.$inferInsert;

// ---------------------------------------------------------------------------
// 5. Gateway API Keys
// ---------------------------------------------------------------------------

export const apiKeys = pgTable(
  'api_keys',
  {
    id: text('id').primaryKey(), // lowercase base32 ID
    label: text('label').notNull(),
    keyHash: text('key_hash').notNull(),
    scope: jsonb('scope').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('api_keys_hash_idx').on(table.keyHash),
    index('api_keys_revoked_idx').on(table.revokedAt),
  ],
);

export type ApiKey = typeof apiKeys.$inferSelect;
export type NewApiKey = typeof apiKeys.$inferInsert;

// ---------------------------------------------------------------------------
// 6. Usage Events & Steps
// ---------------------------------------------------------------------------

export interface AttemptRecord {
  provider: string;
  model: string;
  accountId?: string;
  status: number;
  latencyMs: number;
  error?: string;
}

export const usageEvents = pgTable(
  'usage_events',
  {
    id: text('id').primaryKey(),
    ts: timestamp('ts', { withTimezone: true }).defaultNow().notNull(),
    requestId: text('request_id').notNull(),
    keyId: text('key_id'),
    requested: text('requested').notNull(),
    selectedProvider: text('selected_provider').notNull(),
    selectedModel: text('selected_model').notNull(),
    accountId: text('account_id'),
    status: integer('status').notNull(),
    errorCategory: text('error_category'),
    latencyMs: integer('latency_ms').notNull(),
    ttftMs: integer('ttft_ms'),
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    attempts: jsonb('attempts').$type<AttemptRecord[]>().notNull(),
    fallbackCount: integer('fallback_count').default(0).notNull(),
    comboId: text('combo_id'),
    strategy: text('strategy'),
    upstreamCalls: integer('upstream_calls').default(1).notNull(),
    costAmount: doublePrecision('cost_amount'),
    costCurrency: text('cost_currency').default('USD').notNull(),
    costBasis: text('cost_basis'),
    costCharge: text('cost_charge'),
  },
  (table) => [
    index('usage_events_ts_idx').on(table.ts),
    index('usage_events_key_id_ts_idx').on(table.keyId, table.ts),
    index('usage_events_combo_id_ts_idx').on(table.comboId, table.ts),
  ],
);

export type UsageEvent = typeof usageEvents.$inferSelect;
export type NewUsageEvent = typeof usageEvents.$inferInsert;

export const usageSteps = pgTable(
  'usage_steps',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => usageEvents.id, { onDelete: 'cascade' }),
    stepIndex: integer('step_index').notNull(),
    role: text('role').notNull(),
    provider: text('provider').notNull(),
    modelId: text('model_id').notNull(),
    accountId: text('account_id'),
    status: integer('status').notNull(),
    errorCategory: text('error_category'),
    latencyMs: integer('latency_ms').notNull(),
    ttftMs: integer('ttft_ms'),
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    costAmount: doublePrecision('cost_amount'),
    costBasis: text('cost_basis'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('usage_steps_event_id_idx').on(table.eventId),
    index('usage_steps_provider_model_idx').on(table.provider, table.modelId),
  ],
);

export type UsageStep = typeof usageSteps.$inferSelect;
export type NewUsageStep = typeof usageSteps.$inferInsert;

// ---------------------------------------------------------------------------
// 7. Settings (key-value store, includes config_version & environment)
// ---------------------------------------------------------------------------

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export type Setting = typeof settings.$inferSelect;
export type NewSetting = typeof settings.$inferInsert;

// ---------------------------------------------------------------------------
// 8. Audit Log
// ---------------------------------------------------------------------------

export const auditLog = pgTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    ts: timestamp('ts', { withTimezone: true }).defaultNow().notNull(),
    action: text('action').notNull(),
    actor: text('actor').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    details: jsonb('details').$type<Record<string, unknown> | null>(),
  },
  (table) => [
    index('audit_log_ts_idx').on(table.ts),
    index('audit_log_target_idx').on(table.targetType, table.targetId),
  ],
);

export type AuditLogEntry = typeof auditLog.$inferSelect;
export type NewAuditLogEntry = typeof auditLog.$inferInsert;
