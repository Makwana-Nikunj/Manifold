/**
 * Health state tracking for the gateway.
 * Tracks snapshot status and DB connectivity without per-probe queries.
 *
 * FR-11.1: /health/live reports process liveness only.
 * FR-11.2: /health/ready reports snapshot loaded and recent DB success.
 */

export interface HealthStatus {
  snapshotLoaded: boolean;
  snapshotAge: number | null;
  configStale: boolean;
  lastDbSuccess: number | null;
  bootstrapRequired: boolean;
}

class HealthTracker {
  private _snapshotLoaded = false;
  private _snapshotLoadedAt: number | null = null;
  private _configStale = false;
  private _lastDbSuccess: number | null = null;
  private _bootstrapRequired = false;
  private _dbRecencyThresholdMs: number | null = 120_000;

  setDbRecencyThresholdMs(ms: number | null): void {
    this._dbRecencyThresholdMs = ms;
  }

  markSnapshotLoaded(): void {
    this._snapshotLoaded = true;
    this._snapshotLoadedAt = Date.now();
    this._configStale = false;
  }

  markSnapshotStale(): void {
    this._configStale = true;
  }

  markDbSuccess(): void {
    this._lastDbSuccess = Date.now();
  }

  markBootstrapRequired(): void {
    this._bootstrapRequired = true;
    this._snapshotLoaded = false;
  }

  reset(): void {
    this._snapshotLoaded = false;
    this._snapshotLoadedAt = null;
    this._configStale = false;
    this._lastDbSuccess = null;
    this._bootstrapRequired = false;
    this._dbRecencyThresholdMs = 120_000;
  }

  getStatus(): HealthStatus {
    return {
      snapshotLoaded: this._snapshotLoaded,
      snapshotAge: this._snapshotLoadedAt ? Date.now() - this._snapshotLoadedAt : null,
      configStale: this._configStale,
      lastDbSuccess: this._lastDbSuccess,
      bootstrapRequired: this._bootstrapRequired,
    };
  }

  isReady(): boolean {
    if (this._bootstrapRequired) return false;
    if (!this._snapshotLoaded) return false;

    // DB must have succeeded at least once; enforce elapsed recency window when configured
    if (this._lastDbSuccess === null) return false;
    if (
      this._dbRecencyThresholdMs !== null &&
      Date.now() - this._lastDbSuccess > this._dbRecencyThresholdMs
    ) {
      return false;
    }

    return true;
  }
}

export const healthTracker = new HealthTracker();
