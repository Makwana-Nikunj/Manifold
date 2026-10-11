import type { ComboCandidateInput, CreateComboInput } from '@manifold/shared';
import type { ConfigSnapshot } from '../snapshot/manager.js';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Save-time validator for Combo configurations (§6.10, §6.11, Task 10.10).
 * Enforces Rule R-36 (system caps), Rule R-39 (no nesting), and strategy-specific invariants.
 */
export function validateComboConfig(
  input: Partial<CreateComboInput> & { candidates?: ComboCandidateInput[] },
  snapshot?: ConfigSnapshot | null,
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Name validation
  if (!input.name || !input.name.trim()) {
    errors.push('Combo name is required.');
  } else if (!/^[a-zA-Z0-9_-]+$/.test(input.name)) {
    errors.push('Combo name must only contain alphanumeric characters, underscores, or hyphens.');
  }

  // 2. Candidates validation
  const candidates = input.candidates ?? [];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    errors.push('At least one candidate is required for a combo.');
  } else {
    // Hard cap on candidates (max 10)
    if (candidates.length > 10) {
      errors.push(`Number of candidates (${candidates.length}) exceeds the maximum system cap of 10.`);
    }

    const availableGroups = new Set<string>();

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (!cand) continue;
      const pos = i + 1;

      if (!cand.provider.trim()) {
        errors.push(`Candidate #${pos}: Provider is required.`);
      }
      if (!cand.modelId.trim()) {
        errors.push(`Candidate #${pos}: Model ID is required.`);
      }

      // Rule R-39: Combos reference provider/account/model targets only, never other combos.
      if (cand.modelId.startsWith('combo/')) {
        errors.push(`Candidate #${pos}: Nested combos are forbidden (Rule R-39). Candidate cannot target '${cand.modelId}'.`);
      }

      if (cand.weight !== undefined && cand.weight !== null) {
        if (!Number.isInteger(cand.weight) || cand.weight < 1 || cand.weight > 1000) {
          errors.push(`Candidate #${pos}: Weight must be an integer between 1 and 1000.`);
        }
      }

      const grp = cand.group || 'main';
      availableGroups.add(grp);

      // Snapshot catalog cross-reference if snapshot available
      if (snapshot && cand.provider && cand.modelId) {
        const canonical = `${cand.provider}/${cand.modelId}`;
        const modelRecord = snapshot.models.get(canonical);
        if (!modelRecord) {
          warnings.push(`Candidate #${pos}: Model '${canonical}' is not registered in the catalog yet.`);
        } else if (!modelRecord.enabled) {
          warnings.push(`Candidate #${pos}: Model '${canonical}' is currently disabled.`);
        }
      }
    }

    // 3. Strategy-specific validation
    const strategy = input.strategy ?? 'fallback';

    if (strategy === 'smart') {
      const sCfg = (input.strategyConfig || {}) as {
        rules?: Array<{
          id: string;
          use_group: string;
          when?: { task?: string[] };
        }>;
        default?: { use_group: string };
        allowed_tasks?: string[];
      };

      if (!sCfg.rules || !Array.isArray(sCfg.rules) || sCfg.rules.length === 0) {
        warnings.push("Smart strategy has no rules defined. It will always fall back to the default group.");
      } else {
        for (const rule of sCfg.rules) {
          if (!rule.use_group) {
            errors.push(`Smart rule '${rule.id}': 'use_group' is required.`);
          } else if (!availableGroups.has(rule.use_group)) {
            warnings.push(
              `Smart rule '${rule.id}': References group '${rule.use_group}' which matches no candidates in this combo.`,
            );
          }

          if (rule.when?.task && sCfg.allowed_tasks) {
            for (const t of rule.when.task) {
              if (!sCfg.allowed_tasks.includes(t)) {
                warnings.push(`Smart rule '${rule.id}': Task '${t}' is not listed in allowed_tasks.`);
              }
            }
          }
        }
      }

      if (sCfg.default?.use_group && !availableGroups.has(sCfg.default.use_group)) {
        warnings.push(
          `Smart strategy default references group '${sCfg.default.use_group}' which matches no candidates in this combo.`,
        );
      }
    } else if (strategy === 'weighted') {
      const hasWeights = candidates.some((c) => typeof c.weight === 'number' && c.weight > 0);
      if (!hasWeights) {
        warnings.push("Weighted strategy selected, but no candidate weights were specified (all defaulting to 1).");
      }
    } else if (strategy === 'cost_optimized' && snapshot) {
      let knownPriceCount = 0;
      for (const cand of candidates) {
        const model = snapshot.models.get(`${cand.provider}/${cand.modelId}`);
        if (model?.priceInputPerMtok != null || model?.priceOutputPerMtok != null) {
          knownPriceCount++;
        }
      }
      if (knownPriceCount === 0) {
        warnings.push("Cost-optimized strategy selected, but none of the candidates have known pricing configured.");
      }
    } else if (strategy === 'context_optimized' && snapshot) {
      let knownContextCount = 0;
      for (const cand of candidates) {
        const model = snapshot.models.get(`${cand.provider}/${cand.modelId}`);
        if (model?.contextLimit != null && model.contextLimit > 0) {
          knownContextCount++;
        }
      }
      if (knownContextCount === 0) {
        warnings.push("Context-optimized strategy selected, but none of the candidates have known context limits configured.");
      }
    }
  }

  // 4. Policy limits validation
  if (input.policy) {
    if (input.policy.maxAttempts > 10) {
      errors.push(`Policy maxAttempts (${input.policy.maxAttempts}) exceeds system cap of 10.`);
    }
    if (input.policy.deadlineMs > 300_000) {
      errors.push(`Policy deadlineMs (${input.policy.deadlineMs}) exceeds system cap of 300,000ms.`);
    }
  }

  // 5. Budget validation (§6.5, Task 11.4)
  if (input.budget) {
    const budget = input.budget;
    const windowSec = typeof budget['window_seconds'] === 'number' ? budget['window_seconds'] : 3600;
    if (windowSec < 60 || windowSec > 2_592_000) {
      errors.push('Budget window_seconds must be between 60 and 2,592,000 (30 days).');
    }

    const hasCurrencyBudget =
      typeof budget['max_cost_per_request'] === 'number' || typeof budget['max_cost_per_window'] === 'number';
    const onUnknownPrice = typeof budget['on_unknown_price'] === 'string' ? budget['on_unknown_price'] : 'block';

    if (hasCurrencyBudget && snapshot) {
      for (const cand of candidates) {
        const canonical = `${cand.provider}/${cand.modelId}`;
        const model = snapshot.models.get(canonical);
        if (!model || model.priceInputPerMtok == null || model.priceOutputPerMtok == null) {
          if (onUnknownPrice === 'block') {
            warnings.push(
              `Target '${canonical}' lacks pricing information while budget policy is 'block'. Calls routing to this target will be blocked.`,
            );
          } else {
            warnings.push(
              `Target '${canonical}' lacks pricing information. Calls routing to this target will be flagged and excluded from cost totals.`,
            );
          }
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
