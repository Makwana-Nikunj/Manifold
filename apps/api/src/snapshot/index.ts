import type { SnapshotManager } from './manager.js';

export * from './manager.js';

let _snapshotManager: SnapshotManager | null = null;

export function setSnapshotManager(manager: SnapshotManager): void {
  _snapshotManager = manager;
}

export function getSnapshotManager(): SnapshotManager | null {
  return _snapshotManager;
}
