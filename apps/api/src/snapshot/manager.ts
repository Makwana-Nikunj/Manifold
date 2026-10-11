import type { EnvironmentConfig, Secret } from '@manifold/shared';
import { decryptCredentials, parseKeyRing, type KeyRing } from '../crypto/encryption.js';
import {
  accountsRepo,
  combosRepo,
  keysRepo,
  modelsRepo,
  settingsRepo,
  type ApiKey,
  type ComboWithCandidates,
  type GatewayDb,
  type Model,
} from '../db/repositories.js';
import { healthTracker } from '../observability/index.js';

export interface DecryptedAccount {
  id: string;
  provider: string;
  label: string;
  credentials: Secret;
  encKeyVersion: string;
  priority: number;
  enabled: boolean;
  status: string;
  lastCheckedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConfigSnapshot {
  version: number;
  loadedAt: Date;
  stale: boolean;
  staleSince: Date | null;
  accounts: Map<string, DecryptedAccount>;
  models: Map<string, Model>;
  combos: Map<string, ComboWithCandidates>;
  apiKeys: Map<string, ApiKey>;
  settings: Record<string, unknown>;
  enableNewStrategies?: boolean;
}

export class SnapshotManager {
  private currentSnapshot: ConfigSnapshot | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private refreshIntervalMs: number;
  private keyring: KeyRing;
  private db: GatewayDb;
  private config: EnvironmentConfig;
  private isRefreshing = false;

  constructor(opts: { db: GatewayDb; config: EnvironmentConfig; refreshIntervalMs?: number }) {
    this.db = opts.db;
    this.config = opts.config;
    this.refreshIntervalMs = opts.refreshIntervalMs ?? 60_000;
    this.keyring = parseKeyRing(opts.config.ENC_KEYS);
  }

  /**
   * Return the current in-memory configuration snapshot.
   * Rule R-1: Hot path reads from memory only — never touches the database.
   */
  public getSnapshot(): ConfigSnapshot | null {
    return this.currentSnapshot;
  }

  /**
   * Age of the current snapshot in milliseconds, or null if not yet loaded.
   */
  public getSnapshotAgeMs(): number | null {
    if (!this.currentSnapshot) return null;
    return Date.now() - this.currentSnapshot.loadedAt.getTime();
  }

  /**
   * Load the snapshot initially or refresh if database version has changed.
   * Atomic swap ensures readers never see intermediate states.
   */
  public async refresh(): Promise<ConfigSnapshot> {
    if (this.isRefreshing) {
      if (this.currentSnapshot) return this.currentSnapshot;
    }

    this.isRefreshing = true;
    try {
      const dbVersion = await settingsRepo.getConfigVersion(this.db);

      // If we already have a loaded snapshot and DB version hasn't changed, just mark fresh
      if (this.currentSnapshot && this.currentSnapshot.version === dbVersion) {
        if (this.currentSnapshot.stale) {
          this.currentSnapshot.stale = false;
          this.currentSnapshot.staleSince = null;
        }
        return this.currentSnapshot;
      }

      // Load all records from database
      const [rawAccounts, rawModels, rawCombos, rawKeys, rawSettings] = await Promise.all([
        accountsRepo.getAll(this.db),
        modelsRepo.getAll(this.db),
        combosRepo.getAllWithCandidates(this.db),
        keysRepo.getAll(this.db),
        this.loadSettingsMap(),
      ]);

      // Decrypt credentials into Secret wrapper
      const accounts = new Map<string, DecryptedAccount>();
      for (const acc of rawAccounts) {
        let credentials: Secret;
        try {
          credentials = decryptCredentials(
            acc.credentialsEnc,
            acc.id,
            acc.encKeyVersion,
            this.keyring,
          );
        } catch (err) {
          process.stderr.write(
            `[snapshot-warning] Failed to decrypt account ${acc.id}: ${(err as Error).message}\n`,
          );
          continue;
        }

        accounts.set(acc.id, {
          id: acc.id,
          provider: acc.provider,
          label: acc.label,
          credentials,
          encKeyVersion: acc.encKeyVersion,
          priority: acc.priority,
          enabled: acc.enabled,
          status: acc.status,
          lastCheckedAt: acc.lastCheckedAt,
          createdAt: acc.createdAt,
          updatedAt: acc.updatedAt,
        });
      }

      const models = new Map<string, Model>();
      for (const m of rawModels) {
        models.set(`${m.provider}/${m.modelId}`, m);
      }

      const combos = new Map<string, ComboWithCandidates>();
      for (const c of rawCombos) {
        combos.set(c.name, c);
      }

      const apiKeys = new Map<string, ApiKey>();
      for (const k of rawKeys) {
        apiKeys.set(k.id, k);
      }

      const nextSnapshot: ConfigSnapshot = {
        version: dbVersion,
        loadedAt: new Date(),
        stale: false,
        staleSince: null,
        accounts,
        models,
        combos,
        apiKeys,
        settings: rawSettings,
        enableNewStrategies: this.config.ENABLE_NEW_STRATEGIES,
      };

      // Atomic swap
      this.currentSnapshot = nextSnapshot;
      healthTracker.markDbSuccess();
      return nextSnapshot;
    } catch (err) {
      healthTracker.markSnapshotStale();
      if (this.currentSnapshot) {
        // Fall back to last-known-good snapshot and mark as stale
        this.currentSnapshot.stale = true;
        this.currentSnapshot.staleSince ??= new Date();
        process.stderr.write(
          `[snapshot-refresh-error] Preserving last-known-good snapshot. Error: ${(err as Error).message}\n`,
        );
        return this.currentSnapshot;
      }
      throw err;
    } finally {
      this.isRefreshing = false;
    }
  }

  /**
   * Immediately patch a key's revoked status in the in-memory snapshot before returning.
   * §6.9: Admin writes commit to Postgres first, then patch the in-process snapshot immediately.
   */
  public patchKeyRevoked(keyId: string, revokedAt: Date): void {
    if (!this.currentSnapshot) return;
    const key = this.currentSnapshot.apiKeys.get(keyId);
    if (key) {
      key.revokedAt = revokedAt;
    }
  }

  /**
   * Start periodic background refresh interval.
   */
  public startPeriodicRefresh(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setInterval(() => {
      void this.refresh().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[periodic-refresh-failed] ${msg}\n`);
      });
    }, this.refreshIntervalMs);
  }

  /**
   * Stop periodic background refresh interval.
   */
  public stopPeriodicRefresh(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private async loadSettingsMap(): Promise<Record<string, unknown>> {
    const env = await settingsRepo.getEnvironment(this.db);
    return {
      environment: env,
    };
  }
}
