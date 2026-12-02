import crypto from 'node:crypto';
import { Secret } from '@manifold/shared';
import { decryptCredentials, encryptCredentials, type KeyRing } from '../../crypto/encryption.js';
import { type GatewayDb } from '../../db/client.js';
import { type OAuthFlow } from '../../db/schema.js';
import { OAuthError } from './errors.js';

export function hashState(state: string): string {
  return crypto.createHash('sha256').update(state, 'utf8').digest('hex');
}

export function generatePkce(): { verifier: Secret; challenge: string } {
  // RFC 7636: 43 to 128 characters unreserved
  const rawVerifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto
    .createHash('sha256')
    .update(rawVerifier, 'utf8')
    .digest('base64url');
  return {
    verifier: new Secret(rawVerifier),
    challenge,
  };
}

export function generateState(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function generateFlowId(): string {
  return `fl_${crypto.randomBytes(12).toString('hex')}`;
}

export interface CreatePkceFlowParams {
  preset: string;
  sessionId: string;
  accountId?: string;
  ttlSeconds: number;
  keyVersion: string;
  keyring: KeyRing;
}

export interface CreateDeviceFlowParams {
  preset: string;
  sessionId: string;
  accountId?: string;
  userCode: string;
  verificationUri: string;
  intervalS: number;
  expiresInS: number;
}

const TERMINAL_STATUSES = new Set([
  'consumed',
  'cancelled',
  'expired',
  'failed',
  'aborted',
  'connected',
  'denied',
]);

const MAX_IN_MEMORY_FLOWS = 1000;

/**
 * In-memory TTL store for short-lived OAuth PKCE & Device flows.
 * Single-instance deployment: avoids Postgres writes and 1-2s polling reads during login.
 * Device codes are NEVER stored here (held in-memory by DevicePoller, Rule R-58).
 */
export class FlowStore {
  private readonly flows = new Map<string, OAuthFlow>();
  private readonly stateIndex = new Map<string, string>();

  constructor(
    _db: GatewayDb | null,
    private readonly keyVersion: string,
    private readonly keyring: KeyRing,
  ) {}

  clear(): void {
    this.flows.clear();
    this.stateIndex.clear();
  }

  private evictIfFull(): void {
    if (this.flows.size < MAX_IN_MEMORY_FLOWS) return;
    const oldestKey = this.flows.keys().next().value;
    if (oldestKey) {
      const removed = this.flows.get(oldestKey);
      if (removed?.stateHash) {
        this.stateIndex.delete(removed.stateHash);
      }
      this.flows.delete(oldestKey);
    }
  }

  /**
   * Count active pending flows, optionally filtered by preset and/or session.
   */
  async countPendingFlows(filters?: { sessionId?: string; preset?: string }): Promise<number> {
    await this.sweepExpiredFlows();
    const now = new Date();
    let count = 0;

    for (const flow of this.flows.values()) {
      if (flow.status !== 'pending' || flow.expiresAt <= now) continue;
      if (filters?.sessionId && flow.sessionId !== filters.sessionId) continue;
      if (filters?.preset && flow.preset !== filters.preset) continue;
      count++;
    }

    return count;
  }

  /**
   * Create and store a new PKCE flow with encrypted verifier (AAD = flowId).
   */
  async createPkceFlow(
    params: CreatePkceFlowParams,
  ): Promise<{ flowId: string; state: string; challenge: string; expiresAt: Date }> {
    await this.sweepExpiredFlows();
    this.evictIfFull();

    const flowId = generateFlowId();
    const state = generateState();
    const stateHash = hashState(state);
    const { verifier, challenge } = generatePkce();

    const encryptedVerifier = encryptCredentials(
      verifier,
      flowId,
      params.keyVersion,
      params.keyring,
    );

    const now = new Date();
    const expiresAt = new Date(now.getTime() + params.ttlSeconds * 1000);

    const flow: OAuthFlow = {
      id: flowId,
      flowType: 'pkce',
      preset: params.preset,
      state: null,
      stateHash,
      pkceVerifierEnc: encryptedVerifier.toString('base64'),
      sessionId: params.sessionId,
      accountId: params.accountId ?? null,
      status: 'pending',
      userCode: null,
      verificationUri: null,
      intervalS: null,
      expiresAt,
      consumedAt: null,
      createdAt: now,
    };

    this.flows.set(flowId, flow);
    this.stateIndex.set(stateHash, flowId);

    return { flowId, state, challenge, expiresAt };
  }

  /**
   * Create and store a new Device flow.
   * Device code is NEVER stored here (held in-memory by DevicePoller, R-58).
   */
  async createDeviceFlow(
    params: CreateDeviceFlowParams,
  ): Promise<{ flowId: string; expiresAt: Date }> {
    await this.sweepExpiredFlows();
    this.evictIfFull();

    const flowId = generateFlowId();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + params.expiresInS * 1000);

    const flow: OAuthFlow = {
      id: flowId,
      flowType: 'device',
      preset: params.preset,
      state: null,
      stateHash: null,
      pkceVerifierEnc: null,
      sessionId: params.sessionId,
      accountId: params.accountId ?? null,
      status: 'pending',
      userCode: params.userCode,
      verificationUri: params.verificationUri,
      intervalS: params.intervalS,
      expiresAt,
      consumedAt: null,
      createdAt: now,
    };

    this.flows.set(flowId, flow);

    return { flowId, expiresAt };
  }

  /**
   * Atomically consume a PKCE flow.
   * State replay, expiration, or wrong session fails atomically.
   */
  async consumePkceFlow(params: {
    state: string;
    sessionId: string;
  }): Promise<{ flow: OAuthFlow; verifier: Secret }> {
    await Promise.resolve();
    const stateHash = hashState(params.state);
    const now = new Date();

    const flowId = this.stateIndex.get(stateHash);
    const flow = flowId ? this.flows.get(flowId) : undefined;

    if (
      !flow ||
      flow.status !== 'pending' ||
      flow.expiresAt <= now ||
      flow.sessionId !== params.sessionId
    ) {
      throw new OAuthError('oauth_state_invalid', 'Invalid, expired, or already consumed state');
    }

    flow.status = 'consumed';
    flow.consumedAt = now;

    if (!flow.pkceVerifierEnc) {
      throw new OAuthError('oauth_provider_error', 'Missing encrypted PKCE verifier for flow');
    }

    const encryptedBuf = Buffer.from(flow.pkceVerifierEnc, 'base64');
    const verifier = decryptCredentials(
      encryptedBuf,
      flow.id,
      this.keyVersion,
      this.keyring,
    );

    return { flow: { ...flow }, verifier };
  }

  /**
   * Get safe flow status by ID.
   */
  getFlow(id: string): Promise<OAuthFlow | null> {
    const flow = this.flows.get(id);
    if (!flow) return Promise.resolve(null);

    if (flow.status === 'pending' && flow.expiresAt <= new Date()) {
      flow.status = 'expired';
    }

    return Promise.resolve({ ...flow });
  }

  /**
   * Look up a flow by its state hash and session ID.
   */
  getFlowByStateHash(stateHash: string, sessionId: string): Promise<OAuthFlow | null> {
    const flowId = this.stateIndex.get(stateHash);
    if (!flowId) return Promise.resolve(null);
    const flow = this.flows.get(flowId);
    if (!flow || flow.sessionId !== sessionId) return Promise.resolve(null);
    return Promise.resolve({ ...flow });
  }

  /**
   * Cancel a pending flow.
   */
  cancelFlow(id: string, sessionId: string): Promise<boolean> {
    const flow = this.flows.get(id);
    if (!flow || flow.sessionId !== sessionId || flow.status !== 'pending') {
      return Promise.resolve(false);
    }

    flow.status = 'cancelled';
    return Promise.resolve(true);
  }

  /**
   * Update flow status and optional accountId (for device flow or completed flows).
   */
  updateFlowStatus(
    id: string,
    status: 'connected' | 'denied' | 'expired' | 'failed' | 'aborted',
    accountId?: string,
  ): Promise<void> {
    const flow = this.flows.get(id);
    if (!flow) return Promise.resolve();
    flow.status = status;
    if (accountId) {
      flow.accountId = accountId;
    }
    return Promise.resolve();
  }

  /**
   * Startup sweep: abort all pending device flows (device codes in memory lost).
   */
  abortPendingDeviceFlowsOnBoot(): Promise<number> {
    let count = 0;
    for (const flow of this.flows.values()) {
      if (flow.flowType === 'device' && flow.status === 'pending') {
        flow.status = 'aborted';
        count++;
      }
    }
    return Promise.resolve(count);
  }

  /**
   * Sweep terminal/expired flows older than 1 hour.
   */
  sweepExpiredFlows(): Promise<number> {
    const cutoff = new Date(Date.now() - 3600 * 1000);
    let cleaned = 0;

    for (const [id, flow] of this.flows.entries()) {
      const shouldSweep =
        (flow.status === 'pending' && flow.expiresAt <= cutoff) ||
        (TERMINAL_STATUSES.has(flow.status) && flow.createdAt <= cutoff);

      if (shouldSweep) {
        if (flow.stateHash) {
          this.stateIndex.delete(flow.stateHash);
        }
        this.flows.delete(id);
        cleaned++;
      }
    }

    return Promise.resolve(cleaned);
  }
}
