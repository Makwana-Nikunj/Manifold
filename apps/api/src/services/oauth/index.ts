import type { EnvironmentConfig } from '@manifold/shared';
import { parseKeyRing, type KeyRing } from '../../crypto/encryption.js';
import type { GatewayDb } from '../../db/client.js';
import type { SnapshotManager } from '../../snapshot/manager.js';
import { OAuthCoordinator } from './coordinator.js';
import { FakeOAuthDriver } from './drivers/fake-oauth.js';
import { KiloCodeDriver } from './drivers/kilocode.js';
import { KiroDriver } from './drivers/kiro.js';
import { ClaudeDriver } from './drivers/claude.js';
import { AmazonQDriver } from './drivers/amazon-q.js';
import { GitHubDriver } from './drivers/github.js';
import { CodexDriver } from './drivers/codex.js';
import { AntigravityDriver } from './drivers/antigravity.js';
import { XAIOAuthDriver } from './drivers/xai.js';
import { ClineDriver } from './drivers/cline.js';
import { GitLabDriver } from './drivers/gitlab.js';
import { FlowStore } from './flow-store.js';
import { OAuthRefresher } from './refresher.js';

export * from './types.js';
export * from './errors.js';
export * from './flow-store.js';
export * from './device-poller.js';
export * from './coordinator.js';
export * from './refresher.js';
export * from './drivers/kilocode.js';
export * from './drivers/kiro.js';
export * from './drivers/claude.js';
export * from './drivers/amazon-q.js';
export * from './drivers/github.js';
export * from './drivers/codex.js';
export * from './drivers/antigravity.js';
export * from './drivers/antigravity-import.js';
export * from './drivers/antigravity-project-gate.js';
export * from './drivers/antigravity-config.js';
export * from './drivers/xai.js';
export * from './drivers/cline.js';
export * from './drivers/gitlab.js';

let _flowStore: FlowStore | null = null;
let _coordinator: OAuthCoordinator | null = null;
let _refresher: OAuthRefresher | null = null;

export interface InitOAuthOptions {
  db: GatewayDb;
  config: EnvironmentConfig;
  snapshotManager: SnapshotManager;
  keyring?: KeyRing;
}

export function initOAuthServices(options: InitOAuthOptions): {
  flowStore: FlowStore;
  coordinator: OAuthCoordinator;
  refresher: OAuthRefresher;
} {
  const keyring = options.keyring ?? parseKeyRing(options.config.ENC_KEYS);

  _flowStore = new FlowStore(
    options.db,
    options.config.ENC_CURRENT_VERSION,
    keyring,
  );

  _coordinator = new OAuthCoordinator(
    options.db,
    options.config,
    keyring,
    _flowStore,
    options.snapshotManager,
  );

  // Register dev/test fake driver
  const fakeDriver = new FakeOAuthDriver();
  _coordinator.registerDriver('fake-oauth', fakeDriver);
  _coordinator.registerDriver('fake-oauth-device', fakeDriver);

  // Register production drivers per Oauth-Complete-Guide.md
  const kilocodeDriver = new KiloCodeDriver({
    baseUrl: process.env['KILOCODE_BASE_URL'],
    deviceUrl: process.env['KILOCODE_DEVICE_URL'],
  });
  _coordinator.registerDriver('kilocode', kilocodeDriver);

  const kiroDriver = new KiroDriver({
    baseUrl: process.env['KIRO_BASE_URL'],
    deviceUrl: process.env['KIRO_DEVICE_URL'],
    tokenUrl: process.env['KIRO_TOKEN_URL'],
    clientId: process.env['KIRO_CLIENT_ID'],
    clientSecret: process.env['KIRO_CLIENT_SECRET'],
  });
  _coordinator.registerDriver('kiro', kiroDriver);

  const amazonQDriver = new AmazonQDriver({
    baseUrl: process.env['AMAZON_Q_BASE_URL'],
    deviceUrl: process.env['AMAZON_Q_DEVICE_URL'],
    tokenUrl: process.env['AMAZON_Q_TOKEN_URL'],
    clientId: process.env['AMAZON_Q_CLIENT_ID'],
    clientSecret: process.env['AMAZON_Q_CLIENT_SECRET'],
  });
  _coordinator.registerDriver('amazon-q', amazonQDriver);

  const claudeDriver = new ClaudeDriver({
    authorizeUrl: process.env['CLAUDE_OAUTH_AUTHORIZE_URL'],
    tokenUrl: process.env['CLAUDE_OAUTH_TOKEN_URL'],
    clientId: process.env['CLAUDE_OAUTH_CLIENT_ID'],
    clientSecret: process.env['CLAUDE_OAUTH_CLIENT_SECRET'],
  });
  _coordinator.registerDriver('claude', claudeDriver);

  const githubDriver = new GitHubDriver();
  _coordinator.registerDriver('github', githubDriver);
  _coordinator.registerDriver('ghe-copilot', githubDriver);

  const codexDriver = new CodexDriver();
  _coordinator.registerDriver('codex', codexDriver);

  const antigravityDriver = new AntigravityDriver();
  _coordinator.registerDriver('antigravity', antigravityDriver);

  const xaiDriver = new XAIOAuthDriver();
  _coordinator.registerDriver('xai-oauth', xaiDriver);

  const clineDriver = new ClineDriver();
  _coordinator.registerDriver('cline', clineDriver);
  _coordinator.registerDriver('clinepass', clineDriver);

  const gitlabDriver = new GitLabDriver();
  _coordinator.registerDriver('gitlab-duo', gitlabDriver);

  _refresher = new OAuthRefresher(
    options.db,
    options.config,
    keyring,
    _coordinator,
    options.snapshotManager,
  );

  return {
    flowStore: _flowStore,
    coordinator: _coordinator,
    refresher: _refresher,
  };
}

import { getDb } from '../../db/client.js';
import { getConfig } from '../../config/index.js';
import { getSnapshotManager } from '../../snapshot/index.js';

function ensureInitialized(): void {
  if (_coordinator && _flowStore && _refresher) return;
  try {
    const db = getDb();
    const config = getConfig();
    const sm = getSnapshotManager();
    if (db && config && sm) {
      initOAuthServices({ db, config, snapshotManager: sm });
    }
  } catch {
    // If db/config not ready yet, continue
  }
}

export function getOAuthCoordinator(): OAuthCoordinator {
  ensureInitialized();
  if (!_coordinator) {
    throw new Error('OAuth services not initialized. Call initOAuthServices() first.');
  }
  return _coordinator;
}

export function getOAuthRefresher(): OAuthRefresher {
  ensureInitialized();
  if (!_refresher) {
    throw new Error('OAuth services not initialized. Call initOAuthServices() first.');
  }
  return _refresher;
}

export function getFlowStore(): FlowStore {
  ensureInitialized();
  if (!_flowStore) {
    throw new Error('OAuth services not initialized. Call initOAuthServices() first.');
  }
  return _flowStore;
}
