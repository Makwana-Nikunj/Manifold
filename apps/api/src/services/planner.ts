import type { KeyScope } from '@manifold/shared';
import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../middleware/gateway-error.js';
import { getPreset } from '../providers/presets.js';
import type { ProviderPreset } from '../providers/types.js';
import type { ValidatedChatRequest } from '../routes/v1/validation.js';
import type { ConfigSnapshot } from '../snapshot/manager.js';
import type { HealthState } from './health-state.js';
import {
  getFallbackOrderingStrategy,
  getOrderingStrategy,
} from './ordering/registry.js';
import type { PlanOptions, RouteCandidate, RoutePlan } from './planner-types.js';

export type { PlanOptions, RouteCandidate, RoutePlan };

/**
 * Checks whether a request contains image URL parts (vision capability required).
 */
function requestHasVision(req: ValidatedChatRequest): boolean {
  if (!Array.isArray(req.messages)) return false;
  for (const msg of req.messages) {
    if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === 'image_url') {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Evaluates whether a requested direct model is permitted under the given key scope.
 * If keyScope is null/undefined or has neither allowedModels nor allowedCombos defined, all models are allowed.
 * If allowedModels is defined, canonicalName must be in allowedModels.
 * If allowedCombos is defined and allowedModels is not, direct models are not permitted.
 */
export function isModelAllowedByKeyScope(
  canonicalName: string,
  keyScope?: KeyScope | null,
): boolean {
  if (!keyScope) return true;
  const hasModelConstraint = keyScope.allowedModels !== undefined;
  const hasComboConstraint = keyScope.allowedCombos !== undefined;
  if (!hasModelConstraint && !hasComboConstraint) return true;

  if (hasModelConstraint) {
    const list = keyScope.allowedModels ?? [];
    return list.includes('*') || list.includes(canonicalName);
  }
  // If only allowedCombos is specified, direct models are forbidden
  return false;
}

/**
 * Evaluates whether a requested combo is permitted under the given key scope.
 * If keyScope is null/undefined or has neither allowedModels nor allowedCombos defined, all combos are allowed.
 */
export function isComboAllowedByKeyScope(comboName: string, keyScope?: KeyScope | null): boolean {
  if (!keyScope) return true;
  const hasModelConstraint = keyScope.allowedModels !== undefined;
  const hasComboConstraint = keyScope.allowedCombos !== undefined;
  if (!hasModelConstraint && !hasComboConstraint) return true;

  const canonicalId = comboName.startsWith('combo/') ? comboName : `combo/${comboName}`;
  const bareName = comboName.startsWith('combo/') ? comboName.slice(6) : comboName;

  if (hasComboConstraint) {
    const list = keyScope.allowedCombos ?? [];
    if (list.includes('*') || list.includes(bareName) || list.includes(canonicalId)) return true;
  }
  if (hasModelConstraint) {
    const list = keyScope.allowedModels ?? [];
    if (list.includes('*') || list.includes(bareName) || list.includes(canonicalId)) return true;
  }
  return false;
}

/**
 * Pure Planner (§6.4, §6.7, Task 4.5).
 * Deterministically maps a requested model and validated request to an ordered list of candidate execution targets.
 */
export function planRoute(
  requestedModel: string,
  request: ValidatedChatRequest,
  snapshot: ConfigSnapshot,
  health: HealthState,
  options?: PlanOptions,
): RoutePlan {
  const trimmed = requestedModel.trim();
  const now = options?.now ?? Date.now();
  const noRetry = options?.noRetryHeader ?? false;
  const keyScope = options?.keyScope ?? null;
  const needsTools = Boolean((request.tools && request.tools.length > 0) || request.tool_choice);
  const needsStream = Boolean(request.stream);
  const needsVision = requestHasVision(request);

  // -------------------------------------------------------------------------
  // 1. Combo Resolution (combo/<name>)
  // -------------------------------------------------------------------------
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

    // Key scope enforcement (§6.10, Task 4.10)
    if (!isComboAllowedByKeyScope(trimmed, keyScope)) {
      throw new GatewayError({
        code: ErrorCode.FORBIDDEN_MODEL,
        message: `Gateway API key is not authorized to access combo '${trimmed}'`,
        status: 403,
      });
    }

    const allowFallback = noRetry ? false : combo.policy.allowFallback;
    const maxAttempts = allowFallback ? combo.policy.maxAttempts : 1;
    const deadlineMs = combo.policy.deadlineMs;
    const ttftTimeoutMs = combo.policy.ttftTimeoutMs;

    const candidates: RouteCandidate[] = [];
    const usedTargetKeys = new Set<string>();
    const eligibleAccountIds = new Set<string>();
    let totalEligibleAccountsCount = 0;
    let rateLimitedAccountsCount = 0;

    // Iterate through candidates in defined position order
    const sortedCandidates = [...combo.candidates].sort((a, b) => a.position - b.position);

    for (const cand of sortedCandidates) {
      // Capability check against model definition
      const modelRecord = snapshot.models.get(`${cand.provider}/${cand.modelId}`);

      if (modelRecord) {
        if (needsTools) {
          if (modelRecord.capabilities.tools === false) {
            continue; // Ineligible
          }
          if (modelRecord.capabilities.tools === null && !combo.policy.allowUnknownCapabilities) {
            continue; // Unknown disallowed
          }
        }

        if (needsStream && modelRecord.capabilities.stream === false) {
          continue;
        }

        if (needsVision) {
          if (modelRecord.capabilities.vision === false) {
            continue;
          }
          if (modelRecord.capabilities.vision === null && !combo.policy.allowUnknownCapabilities) {
            continue;
          }
        }
      }

      // Find eligible accounts for this candidate's provider
      const providerAccounts = Array.from(snapshot.accounts.values())
        .filter((acc) => acc.enabled && acc.provider === cand.provider)
        .filter(
          (acc) =>
            acc.status !== 'disabled' &&
            acc.status !== 'auth_failed' &&
            acc.status !== 'needs_reauth',
        )
        .filter((acc) => {
          if (!cand.accountAllowlist || cand.accountAllowlist.length === 0) return true;
          return cand.accountAllowlist.includes(acc.id);
        })
        .sort((a, b) => a.priority - b.priority);

      totalEligibleAccountsCount += providerAccounts.length;
      for (const account of providerAccounts) {
        eligibleAccountIds.add(account.id);
      }

      for (const account of providerAccounts) {
        // Never try the same account and model target twice for one request (§6.4)
        const targetKey = `${account.id}::${cand.modelId}`;
        if (usedTargetKeys.has(targetKey)) {
          continue;
        }

        // Check health cooldown (§6.7, §9.4)
        if (!health.isAvailable(account.id, now, cand.modelId)) {
          rateLimitedAccountsCount++;
          continue;
        }

        let preset: ProviderPreset;
        try {
          preset = getPreset(cand.provider);
        } catch {
          continue;
        }

        usedTargetKeys.add(targetKey);
        candidates.push({
          provider: cand.provider,
          modelId: cand.modelId,
          group: cand.group,
          weight: cand.weight ?? null,
          account,
          preset,
        });
      }
    }

    if (candidates.length === 0) {
      if (
        totalEligibleAccountsCount > 0 &&
        rateLimitedAccountsCount >= totalEligibleAccountsCount
      ) {
        throw new GatewayError({
          code: ErrorCode.ALL_CANDIDATES_RATE_LIMITED,
          message: `All provider accounts for combo '${trimmed}' are currently in cooldown`,
          status: 429,
          retryable: true,
          retryAfter: health.getSoonestCooldownExpirySeconds(Array.from(eligibleAccountIds), now),
        });
      }

      throw new GatewayError({
        code: ErrorCode.ALL_CANDIDATES_FAILED,
        message: `No eligible provider accounts available for combo '${trimmed}'`,
        status: 502,
      });
    }

    const strategyName = combo.strategy;
    const isNewEnabled = Boolean(snapshot.enableNewStrategies);
    const effectiveStrategyName =
      isNewEnabled || strategyName === 'priority' || strategyName === 'fallback'
        ? strategyName
        : 'fallback';
    const orderingStrategy = getOrderingStrategy(effectiveStrategyName) ?? getFallbackOrderingStrategy();
    const orderedCandidates = orderingStrategy.orderCandidates(candidates, {
      request,
      snapshot,
      health,
      now,
      comboName: combo.name,
      taskHint: options?.taskHint,
      clock: options?.clock,
      rng: options?.rng,
      strategyConfig: combo.strategyConfig,
    });

    return {
      type: 'combo',
      canonicalName: trimmed,
      strategy: strategyName,
      candidates: orderedCandidates.slice(0, maxAttempts),
      policy: {
        deadlineMs,
        maxAttempts,
        ttftTimeoutMs,
        allowFallback,
      },
    };
  }

  // -------------------------------------------------------------------------
  // 2. Direct Provider/Model Resolution (<provider>/<model>)
  // -------------------------------------------------------------------------
  let targetProvider: string;
  let targetModelId: string;
  let canonicalName: string;

  if (trimmed.includes('/')) {
    // Split on the FIRST slash only (§6.4)
    const slashIdx = trimmed.indexOf('/');
    targetProvider = trimmed.slice(0, slashIdx);
    targetModelId = trimmed.slice(slashIdx + 1);
    canonicalName = trimmed;
  } else {
    // -----------------------------------------------------------------------
    // 3. Bare Model ID Resolution (§6.4)
    // -----------------------------------------------------------------------
    let matchingModels = Array.from(snapshot.models.values()).filter(
      (m) => m.enabled && m.modelId === trimmed,
    );

    if (matchingModels.length === 0) {
      const strippedDate = trimmed.replace(/-\d{8}$/, '');
      if (strippedDate !== trimmed) {
        matchingModels = Array.from(snapshot.models.values()).filter(
          (m) => m.enabled && m.modelId === strippedDate,
        );
      }
    }

    // Explicit combo check takes priority over fuzzy vendor suffix or dot/hyphen normalization
    if (matchingModels.length === 0) {
      const comboName = snapshot.combos.has(trimmed)
        ? trimmed
        : snapshot.combos.has(trimmed.replace(/-\d{8}$/, ''))
        ? trimmed.replace(/-\d{8}$/, '')
        : snapshot.combos.has(trimmed.replace(/\./g, '-'))
        ? trimmed.replace(/\./g, '-')
        : snapshot.combos.has(trimmed.replace(/-/g, '.'))
        ? trimmed.replace(/-/g, '.')
        : null;

      if (comboName) {
        return planRoute(`combo/${comboName}`, request, snapshot, health, options);
      }
    }

    if (matchingModels.length === 0) {
      // Suffix match when vendor prefix is in catalog (e.g. "anthropic/claude-haiku-5.5" matching "claude-haiku-5.5")
      matchingModels = Array.from(snapshot.models.values()).filter((m) => {
        if (!m.enabled) return false;
        const bare = m.modelId.includes('/') ? m.modelId.slice(m.modelId.lastIndexOf('/') + 1) : m.modelId;
        return bare === trimmed;
      });
    }

    if (matchingModels.length === 0) {
      // Dot/hyphen version normalization (e.g. "claude-haiku-5-5" matching "claude-haiku-5.5" or "anthropic/claude-haiku-5.5")
      const normalizedTrimmed = trimmed.replace(/\./g, '-');
      matchingModels = Array.from(snapshot.models.values()).filter((m) => {
        if (!m.enabled) return false;
        const bare = m.modelId.includes('/') ? m.modelId.slice(m.modelId.lastIndexOf('/') + 1) : m.modelId;
        return bare.replace(/\./g, '-') === normalizedTrimmed || m.modelId.replace(/\./g, '-') === normalizedTrimmed;
      });
    }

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

    const singleMatch = matchingModels[0];
    if (!singleMatch) {
      throw new GatewayError({
        code: ErrorCode.MODEL_NOT_FOUND,
        message: `Model '${trimmed}' not found`,
        status: 404,
      });
    }

    targetProvider = singleMatch.provider;
    targetModelId = singleMatch.modelId;
    canonicalName = `${targetProvider}/${targetModelId}`;
  }

  const modelRecord = snapshot.models.get(canonicalName);
  if (!modelRecord || !modelRecord.enabled) {
    throw new GatewayError({
      code: ErrorCode.MODEL_NOT_FOUND,
      message: `Model '${canonicalName}' does not exist or is disabled`,
      status: 404,
    });
  }

  // Key scope enforcement (§6.10, Task 4.10)
  if (!isModelAllowedByKeyScope(canonicalName, keyScope)) {
    throw new GatewayError({
      code: ErrorCode.FORBIDDEN_MODEL,
      message: `Gateway API key is not authorized to access model '${canonicalName}'`,
      status: 403,
    });
  }

  // Capability checks for direct model (§6.14, Task 4.8)
  if (needsTools && modelRecord.capabilities.tools !== true) {
    throw new GatewayError({
      code: ErrorCode.UNSUPPORTED_CAPABILITY,
      message: `Model '${canonicalName}' does not support tools`,
      param: 'tools',
      status: 400,
    });
  }

  if (needsStream && modelRecord.capabilities.stream === false) {
    throw new GatewayError({
      code: ErrorCode.UNSUPPORTED_CAPABILITY,
      message: `Model '${canonicalName}' does not support streaming`,
      param: 'stream',
      status: 400,
    });
  }

  if (needsVision && modelRecord.capabilities.vision !== true) {
    throw new GatewayError({
      code: ErrorCode.UNSUPPORTED_CAPABILITY,
      message: `Model '${canonicalName}' does not support vision inputs`,
      param: 'messages',
      status: 400,
    });
  }

  // Find eligible accounts for provider
  const accounts = Array.from(snapshot.accounts.values())
    .filter((acc) => acc.enabled && acc.provider === targetProvider)
    .filter(
      (acc) =>
        acc.status !== 'disabled' &&
        acc.status !== 'auth_failed' &&
        acc.status !== 'needs_reauth',
    )
    .sort((a, b) => a.priority - b.priority);

  if (accounts.length === 0) {
    throw new GatewayError({
      code: ErrorCode.ALL_CANDIDATES_FAILED,
      message: `No active provider accounts configured for provider '${targetProvider}'`,
      status: 502,
    });
  }

  // Filter available accounts (not in cooldown, scope-aware §9.4)
  const availableAccounts = accounts.filter((acc) => health.isAvailable(acc.id, now, targetModelId));

  if (availableAccounts.length === 0) {
    throw new GatewayError({
      code: ErrorCode.ALL_CANDIDATES_RATE_LIMITED,
      message: `All accounts for provider '${targetProvider}' are currently in cooldown`,
      status: 429,
      retryable: true,
      retryAfter: health.getSoonestCooldownExpirySeconds(
        accounts.map((a) => a.id),
        now,
        targetModelId,
      ),
    });
  }

  const preset = getPreset(targetProvider);
  const candidates: RouteCandidate[] = availableAccounts.map((account) => ({
    provider: targetProvider,
    modelId: targetModelId,
    account,
    preset,
  }));

  const maxAttempts = noRetry ? 1 : Math.min(candidates.length, 3);

  return {
    type: 'direct',
    canonicalName,
    candidates: candidates.slice(0, maxAttempts),
    policy: {
      deadlineMs: 60_000,
      maxAttempts,
      ttftTimeoutMs: 15_000,
      allowFallback: !noRetry,
    },
  };
}
