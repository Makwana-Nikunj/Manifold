import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../middleware/gateway-error.js';
import { getPreset } from '../providers/presets.js';
import type { ProviderPreset } from '../providers/types.js';
import type { ConfigSnapshot, DecryptedAccount } from '../snapshot/manager.js';

export interface RouteCandidate {
  provider: string;
  modelId: string;
  account: DecryptedAccount;
  preset: ProviderPreset;
}

export interface RoutePlan {
  type: 'combo' | 'direct';
  canonicalName: string;
  candidates: RouteCandidate[];
}

/**
 * Resolves a requested model name into an ordered list of candidate execution targets (§6.4).
 *
 * Rules:
 * 1. combo/<name>: resolves to a combo fallback chain.
 * 2. <provider>/<model>: split on the first slash only.
 * 3. Bare model ID: accepted ONLY if exactly one enabled model matches.
 *    If multiple models match, rejects with 400 ambiguous_model naming candidates.
 */
export function resolveModelRoute(requestedModel: string, snapshot: ConfigSnapshot): RoutePlan {
  const trimmed = requestedModel.trim();

  // 1. Combo resolution: combo/<name>
  if (trimmed.startsWith('combo/')) {
    const comboName = trimmed.slice(6);
    const combo = snapshot.combos.get(comboName);

    if (!combo || !combo.enabled) {
      throw new GatewayError({
        code: ErrorCode.MODEL_NOT_FOUND,
        message: `Combo '${trimmed}' does not exist or is disabled`,
        status: 404,
      });
    }

    const candidates: RouteCandidate[] = [];
    for (const cand of combo.candidates) {
      // Find eligible enabled accounts for this provider
      const eligibleAccounts = Array.from(snapshot.accounts.values())
        .filter((acc) => acc.enabled && acc.provider === cand.provider)
        .filter((acc) => {
          if (!cand.accountAllowlist || cand.accountAllowlist.length === 0) return true;
          return cand.accountAllowlist.includes(acc.id);
        })
        .sort((a, b) => a.priority - b.priority);

      for (const account of eligibleAccounts) {
        let preset: ProviderPreset;
        try {
          preset = getPreset(cand.provider);
        } catch {
          continue;
        }

        candidates.push({
          provider: cand.provider,
          modelId: cand.modelId,
          account,
          preset,
        });
      }
    }

    if (candidates.length === 0) {
      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: `No active provider accounts available for combo '${trimmed}'`,
        status: 502,
      });
    }

    return {
      type: 'combo',
      canonicalName: trimmed,
      candidates,
    };
  }

  // 2. Direct provider/model resolution
  if (trimmed.includes('/')) {
    const slashIdx = trimmed.indexOf('/');
    const provider = trimmed.slice(0, slashIdx);
    const modelId = trimmed.slice(slashIdx + 1);

    const modelRecord = snapshot.models.get(trimmed);
    if (!modelRecord || !modelRecord.enabled) {
      throw new GatewayError({
        code: ErrorCode.MODEL_NOT_FOUND,
        message: `Model '${trimmed}' does not exist or is disabled`,
        status: 404,
      });
    }

    const accounts = Array.from(snapshot.accounts.values())
      .filter((acc) => acc.enabled && acc.provider === provider)
      .sort((a, b) => a.priority - b.priority);

    if (accounts.length === 0) {
      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: `No active provider accounts configured for provider '${provider}'`,
        status: 502,
      });
    }

    const preset = getPreset(provider);
    const candidates: RouteCandidate[] = accounts.map((account) => ({
      provider,
      modelId,
      account,
      preset,
    }));

    return {
      type: 'direct',
      canonicalName: trimmed,
      candidates,
    };
  }

  // 3. Bare model ID resolution
  const matchingModels = Array.from(snapshot.models.values()).filter(
    (m) => m.enabled && m.modelId === trimmed,
  );

  if (matchingModels.length === 0) {
    throw new GatewayError({
      code: ErrorCode.MODEL_NOT_FOUND,
      message: `Model '${trimmed}' not found`,
      status: 404,
    });
  }

  if (matchingModels.length > 1) {
    const canonicalNames = matchingModels.map((m) => `${m.provider}/${m.modelId}`);
    throw new GatewayError({
      code: ErrorCode.AMBIGUOUS_MODEL,
      message: `Model '${trimmed}' is ambiguous. Please specify one of: ${canonicalNames.join(', ')}`,
      status: 400,
    });
  }

  const selectedModel = matchingModels[0];
  if (!selectedModel) {
    throw new GatewayError({
      code: ErrorCode.MODEL_NOT_FOUND,
      message: `Model '${trimmed}' not found`,
      status: 404,
    });
  }
  const canonicalName = `${selectedModel.provider}/${selectedModel.modelId}`;

  const accounts = Array.from(snapshot.accounts.values())
    .filter((acc) => acc.enabled && acc.provider === selectedModel.provider)
    .sort((a, b) => a.priority - b.priority);

  if (accounts.length === 0) {
    throw new GatewayError({
      code: ErrorCode.ALL_CANDIDATES_FAILED,
      message: `No active provider accounts configured for '${selectedModel.provider}'`,
      status: 502,
    });
  }

  const preset = getPreset(selectedModel.provider);
  const candidates: RouteCandidate[] = accounts.map((account) => ({
    provider: selectedModel.provider,
    modelId: selectedModel.modelId,
    account,
    preset,
  }));

  return {
    type: 'direct',
    canonicalName,
    candidates,
  };
}
