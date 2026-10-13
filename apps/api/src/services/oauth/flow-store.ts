import crypto from 'node:crypto';
import { and, eq, gt, lt, lte, or, sql } from 'drizzle-orm';
import { Secret } from '@manifold/shared';
import { decryptCredentials, encryptCredentials, type KeyRing } from '../../crypto/encryption.js';
import { type GatewayDb } from '../../db/client.js';
import { oauthFlows, type OAuthFlow } from '../../db/schema.js';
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

export class FlowStore {
  constructor(
    private readonly db: GatewayDb,
    private readonly keyVersion: string,
    private readonly keyring: KeyRing,
  ) {}

  /**
   * Count active pending flows, optionally filtered by preset and/or session.
   */
  async countPendingFlows(filters?: { sessionId?: string; preset?: string }): Promise<number> {
    const conditions = [
      eq(oauthFlows.status, 'pending'),
      gt(oauthFlows.expiresAt, new Date()),
    ];

    if (filters?.sessionId) {
      conditions.push(eq(oauthFlows.sessionId, filters.sessionId));
    }
    if (filters?.preset) {
      conditions.push(eq(oauthFlows.preset, filters.preset));
    }

    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(oauthFlows)
      .where(and(...conditions));

    return row?.count ?? 0;
  }

  /**
   * Create and persist a new PKCE flow with encrypted verifier (AAD = flowId).
   */
  async createPkceFlow(
    params: CreatePkceFlowParams,
  ): Promise<{ flowId: string; state: string; challenge: string; expiresAt: Date }> {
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

    const expiresAt = new Date(Date.now() + params.ttlSeconds * 1000);

    await this.db.insert(oauthFlows).values({
      id: flowId,
      flowType: 'pkce',
      preset: params.preset,
      stateHash,
      pkceVerifierEnc: encryptedVerifier.toString('base64'),
      sessionId: params.sessionId,
      accountId: params.accountId ?? null,
      status: 'pending',
      expiresAt,
    });

    return { flowId, state, challenge, expiresAt };
  }

  /**
   * Create and persist a new Device flow.
   * Device code is NEVER stored here (held in-memory by DevicePoller, R-58).
   */
  async createDeviceFlow(
    params: CreateDeviceFlowParams,
  ): Promise<{ flowId: string; expiresAt: Date }> {
    const flowId = generateFlowId();
    const expiresAt = new Date(Date.now() + params.expiresInS * 1000);

    await this.db.insert(oauthFlows).values({
      id: flowId,
      flowType: 'device',
      preset: params.preset,
      sessionId: params.sessionId,
      accountId: params.accountId ?? null,
      status: 'pending',
      userCode: params.userCode,
      verificationUri: params.verificationUri,
      intervalS: params.intervalS,
      expiresAt,
    });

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
    const stateHash = hashState(params.state);
    const now = new Date();

    const [flow] = await this.db
      .update(oauthFlows)
      .set({
        status: 'consumed',
        consumedAt: now,
      })
      .where(
        and(
          eq(oauthFlows.stateHash, stateHash),
          eq(oauthFlows.status, 'pending'),
          gt(oauthFlows.expiresAt, now),
          eq(oauthFlows.sessionId, params.sessionId),
        ),
      )
      .returning();

    if (!flow) {
      throw new OAuthError('oauth_state_invalid', 'Invalid, expired, or already consumed state');
    }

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

    return { flow, verifier };
  }

  /**
   * Get safe flow status by ID.
   */
  async getFlow(id: string): Promise<OAuthFlow | null> {
    const [flow] = await this.db
      .select()
      .from(oauthFlows)
      .where(eq(oauthFlows.id, id));

    if (!flow) return null;

    // Check if expired while pending
    if (flow.status === 'pending' && flow.expiresAt <= new Date()) {
      await this.db
        .update(oauthFlows)
        .set({ status: 'expired' })
        .where(and(eq(oauthFlows.id, id), eq(oauthFlows.status, 'pending')));
      flow.status = 'expired';
    }

    return flow;
  }
  /**
   * Look up a flow by its state hash and session ID.
   */
  async getFlowByStateHash(stateHash: string, sessionId: string): Promise<OAuthFlow | null> {
    const [flow] = await this.db
      .select()
      .from(oauthFlows)
      .where(and(eq(oauthFlows.stateHash, stateHash), eq(oauthFlows.sessionId, sessionId)));
    return flow ?? null;
  }

  /**
   * Cancel a pending flow.
   */
  async cancelFlow(id: string, sessionId: string): Promise<boolean> {
    const result = await this.db
      .update(oauthFlows)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(oauthFlows.id, id),
          eq(oauthFlows.sessionId, sessionId),
          eq(oauthFlows.status, 'pending'),
        ),
      )
      .returning();

    return result.length > 0;
  }

  /**
   * Update flow status and optional accountId (for device flow or completed flows).
   */
  async updateFlowStatus(
    id: string,
    status: 'connected' | 'denied' | 'expired' | 'failed' | 'aborted',
    accountId?: string,
  ): Promise<void> {
    const values: Record<string, unknown> = { status };
    if (accountId) {
      values['accountId'] = accountId;
    }
    await this.db
      .update(oauthFlows)
      .set(values)
      .where(eq(oauthFlows.id, id));
  }

  /**
   * Startup sweep: abort all pending device flows (device codes in memory lost).
   */
  async abortPendingDeviceFlowsOnBoot(): Promise<number> {
    const result = await this.db
      .update(oauthFlows)
      .set({ status: 'aborted' })
      .where(
        and(
          eq(oauthFlows.flowType, 'device'),
          eq(oauthFlows.status, 'pending'),
        ),
      )
      .returning();

    return result.length;
  }

  /**
   * Sweep terminal/expired flows older than 1 hour.
   */
  async sweepExpiredFlows(): Promise<number> {
    const cutoff = new Date(Date.now() - 3600 * 1000);
    const result = await this.db
      .delete(oauthFlows)
      .where(
        or(
          and(eq(oauthFlows.status, 'pending'), lte(oauthFlows.expiresAt, cutoff)),
          and(
            sql`${oauthFlows.status} IN ('consumed', 'cancelled', 'expired', 'failed', 'aborted', 'connected', 'denied')`,
            lte(oauthFlows.createdAt, cutoff),
          ),
        ),
      )
      .returning();

    return result.length;
  }
}
