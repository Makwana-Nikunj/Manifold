import { getConfig } from '../../../config/index.js';
import { decryptCredentials, encryptCredentials, parseKeyRing } from '../../../crypto/encryption.js';
import { getDb } from '../../../db/client.js';
import { providerAccounts } from '../../../db/schema.js';
import { eq } from 'drizzle-orm';
import { getSnapshotManager } from '../../../snapshot/index.js';
import {
  ANTIGRAVITY_BOOTSTRAP_BASE_URLS,
  ANTIGRAVITY_USER_AGENT,
  ANTIGRAVITY_API_CLIENT_HEADER,
} from './antigravity-config.js';

export interface CodeAssistResponse {
  cloudaicompanionProject?: string;
  currentTier?: { id?: string };
  tierId?: string;
  allowedTiers?: Array<{ id?: string }>;
}

const CLOUDCODE_ENDPOINTS = ANTIGRAVITY_BOOTSTRAP_BASE_URLS;

/**
 * Calls POST :loadCodeAssist
 * Fingerprints: User-Agent: antigravity, X-Goog-Api-Client: google-api-nodejs-client/8.0.0
 */
export async function loadCodeAssist(
  accessToken: string,
  signal?: AbortSignal,
): Promise<CodeAssistResponse> {
  for (const base of CLOUDCODE_ENDPOINTS) {
    try {
      const res = await fetch(`${base}:loadCodeAssist`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': 'antigravity/2.5.5 windows/amd64',
          'X-Goog-Api-Client': 'google-api-nodejs-client/8.0.0',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          metadata: {
            ideName: 'antigravity',
            ideType: 'ANTIGRAVITY',
            ideVersion: '2.5.5',
          },
        }),
        signal: signal ?? AbortSignal.timeout(8000),
      });

      if (res.ok) {
        return (await res.json()) as CodeAssistResponse;
      }
    } catch {
      // Try next endpoint fallback
    }
  }
  return {};
}

/**
 * Triggers POST :onboardUser and polls operation until done == true
 * Tier fallback: legacy-tier as default (free-tier rejected for paid accounts)
 */
export async function onboardUser(
  accessToken: string,
  tierId = 'legacy-tier',
  signal?: AbortSignal,
): Promise<{ done: boolean; name?: string }> {
  for (const base of CLOUDCODE_ENDPOINTS) {
    try {
      const res = await fetch(`${base}:onboardUser`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': 'antigravity/2.5.5 windows/amd64',
          'X-Goog-Api-Client': 'google-api-nodejs-client/8.0.0',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tierId: tierId || 'legacy-tier',
          metadata: {
            ideName: 'antigravity',
            ideType: 'ANTIGRAVITY',
            ideVersion: '2.5.5',
          },
        }),
        signal: signal ?? AbortSignal.timeout(8000),
      });

      if (res.ok) {
        let op = (await res.json()) as { done?: boolean; name?: string };
        let count = 0;
        while (!op.done && count < 8 && op.name) {
          await new Promise((r) => setTimeout(r, 1000));
          const pollUrl = op.name.startsWith('http') ? op.name : `${base}/${op.name}`;
          const pollRes = await fetch(pollUrl, {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'User-Agent': 'antigravity',
              'X-Goog-Api-Client': 'google-api-nodejs-client/8.0.0',
            },
            signal: signal ?? AbortSignal.timeout(5000),
          });
          if (!pollRes.ok) break;
          op = (await pollRes.json()) as { done?: boolean; name?: string };
          count++;
        }
        return { done: Boolean(op.done), name: op.name };
      }
    } catch {
      // Try next endpoint
    }
  }
  return { done: false };
}

// In-flight mutex per access token suffix to prevent duplicate concurrent onboarding
const inFlightBootstrapLocks = new Map<string, Promise<{ projectId: string | null; requiresManualProject?: boolean }>>();

/**
 * Discovers and bootstraps Antigravity CloudCode projectId:
 * 1. loadCodeAssist
 * 2. onboardUser if cloudaicompanionProject missing
 * 3. retry loadCodeAssist
 */
export async function ensureAntigravityProjectAssigned(
  accessToken: string,
  signal?: AbortSignal,
): Promise<{ projectId: string | null; requiresManualProject?: boolean }> {
  const cacheKey = accessToken.slice(-20);
  const existingPromise = inFlightBootstrapLocks.get(cacheKey);
  if (existingPromise) {
    return await existingPromise;
  }

  const promise = (async () => {
    try {
      let res = await loadCodeAssist(accessToken, signal);
      if (res.cloudaicompanionProject) {
        return { projectId: res.cloudaicompanionProject };
      }

      // Fallback tier from currentTier or default legacy-tier
      const tierId = res.currentTier?.id || res.tierId || 'legacy-tier';
      const op = await onboardUser(accessToken, tierId, signal);

      res = await loadCodeAssist(accessToken, signal);
      if (res.cloudaicompanionProject) {
        return { projectId: res.cloudaicompanionProject };
      }

      // If onboardUser completed 200 without cloudaicompanionProject, manual project is required (BYOP)
      return {
        projectId: null,
        requiresManualProject: op.done,
      };
    } catch {
      return { projectId: null };
    }
  })();

  inFlightBootstrapLocks.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inFlightBootstrapLocks.delete(cacheKey);
  }
}

/**
 * Persists discovered projectId to database and in-memory snapshot
 * Fix #8491: Writes to both oauthMeta.metadata.projectId and encrypted providerData.projectId
 */
export async function persistDiscoveredAntigravityProjectId(
  accountId: string,
  projectId: string,
): Promise<void> {
  const db = getDb();
  const [account] = await db
    .select()
    .from(providerAccounts)
    .where(eq(providerAccounts.id, accountId));

  if (!account) return;

  const currentMeta = (account.oauthMeta as Record<string, unknown>) || {};
  const currentInner = (currentMeta['metadata'] as Record<string, unknown>) || {};

  // If operator has manually configured a project override, never overwrite
  if (currentInner['isProjectIdManual']) {
    return;
  }

  const updatedMeta = {
    ...currentMeta,
    metadata: {
      ...currentInner,
      projectId,
      requires_manual_project: false,
    },
  };

  const config = getConfig();
  const keyring = parseKeyRing(config.ENC_KEYS);

  try {
    const decrypted = decryptCredentials(
      account.credentialsEnc,
      account.id,
      account.encKeyVersion,
      keyring,
    );

    let parsedJson: Record<string, unknown> = {};
    try {
      parsedJson = JSON.parse(decrypted.unwrap());
    } catch {
      parsedJson = {};
    }

    const providerData = (parsedJson['providerData'] as Record<string, unknown>) || {};
    providerData['projectId'] = projectId;
    parsedJson['providerData'] = providerData;

    const reEncrypted = encryptCredentials(
      JSON.stringify(parsedJson),
      account.id,
      config.ENC_CURRENT_VERSION,
      keyring,
    );

    await db
      .update(providerAccounts)
      .set({
        oauthMeta: updatedMeta,
        credentialsEnc: reEncrypted,
        encKeyVersion: config.ENC_CURRENT_VERSION,
        credRev: account.credRev + 1,
        status: 'healthy',
        updatedAt: new Date(),
      })
      .where(eq(providerAccounts.id, account.id));
  } catch {
    await db
      .update(providerAccounts)
      .set({
        oauthMeta: updatedMeta,
        status: 'healthy',
        updatedAt: new Date(),
      })
      .where(eq(providerAccounts.id, account.id));
  }

  await getSnapshotManager()?.refresh();
}
