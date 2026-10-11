import {
  MAX_COMBO_UPSTREAM_CALLS,
  MAX_PIPELINE_STAGES,
  MAX_STRATEGY_FAN_OUT,
  type ComboCandidateInput,
} from '@manifold/shared';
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
  input: {
    name?: string;
    description?: string | null;
    enabled?: boolean;
    strategy?: string;
    strategyConfig?: unknown;
    budget?: unknown;
    policy?: unknown;
    candidates?: Array<Partial<ComboCandidateInput> & { provider: string; modelId: string }>;
  },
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
    } else if (strategy === 'parallel_compare') {
      const participants = candidates.filter((c) => !c.group || c.group === 'main' || c.group === 'candidates');
      if (participants.length > MAX_STRATEGY_FAN_OUT) {
        errors.push(
          `Parallel compare strategy candidate count (${participants.length}) exceeds the maximum fan-out cap of ${MAX_STRATEGY_FAN_OUT}.`,
        );
      }
      if (participants.length > MAX_COMBO_UPSTREAM_CALLS) {
        errors.push(
          `Parallel compare worst-case upstream call count (${participants.length}) exceeds system cap of ${MAX_COMBO_UPSTREAM_CALLS}.`,
        );
      }
    } else if (strategy === 'synthesis') {
      const participants = candidates.filter((c) => !c.group || c.group === 'main' || c.group === 'candidates');
      if (participants.length > MAX_STRATEGY_FAN_OUT) {
        errors.push(
          `Synthesis candidate participants (${participants.length}) exceeds the maximum fan-out cap of ${MAX_STRATEGY_FAN_OUT}.`,
        );
      }
      if (participants.length === 0) {
        errors.push('Synthesis requires at least one candidate participant.');
      }
      const sCfg = (input.strategyConfig || {}) as {
        min_successes?: number;
      };
      if (sCfg.min_successes !== undefined && sCfg.min_successes > participants.length) {
        errors.push(
          `Synthesis min_successes (${sCfg.min_successes}) cannot exceed candidate count (${participants.length}).`,
        );
      }
      const worstCase = participants.length + 1; // Participants + synthesizer
      if (worstCase > MAX_COMBO_UPSTREAM_CALLS) {
        errors.push(
          `Synthesis worst-case upstream call count (${worstCase}) exceeds system cap of ${MAX_COMBO_UPSTREAM_CALLS}.`,
        );
      }
    } else if (strategy === 'pipeline') {
      const pCfg = (input.strategyConfig || {}) as {
        stages?: Array<{
          id: string;
          role: string;
          use_group: string;
          input: string;
          output?: { type: string };
          on_failure?: string;
          on_invalid?: string;
          allow_tools?: boolean;
          require_distinct_provider_from?: string[];
        }>;
        revision?: {
          max_revisions: number;
          when: string;
          target_stage: string;
        };
        final?: string;
      };

      const stages = pCfg.stages ?? [];
      if (!Array.isArray(stages) || stages.length === 0) {
        errors.push('Pipeline strategy requires at least one stage defined in strategyConfig.stages.');
      } else {
        if (stages.length > MAX_PIPELINE_STAGES) {
          errors.push(
            `Pipeline stages count (${stages.length}) exceeds the maximum system cap of ${MAX_PIPELINE_STAGES}.`,
          );
        }

        const seenStageIds = new Set<string>();
        for (let idx = 0; idx < stages.length; idx++) {
          const st = stages[idx];
          if (!st) continue;
          if (!st.id || !st.id.trim()) {
            errors.push(`Pipeline stage #${idx + 1}: Stage 'id' is required.`);
          } else if (seenStageIds.has(st.id)) {
            errors.push(`Pipeline stage '${st.id}': Duplicate stage ID found.`);
          } else {
            seenStageIds.add(st.id);
          }

          if (!st.use_group || !st.use_group.trim()) {
            errors.push(`Pipeline stage '${st.id || idx + 1}': 'use_group' is required.`);
          } else if (!availableGroups.has(st.use_group)) {
            warnings.push(
              `Pipeline stage '${st.id}': References group '${st.use_group}' which matches no candidates in this combo.`,
            );
          }

          // Linear dependency and skip check
          const stageInput = typeof st.input === 'string' ? st.input : '';
          const depMatches = Array.from(stageInput.matchAll(/\{\{stage\.([a-zA-Z0-9_-]+)\.output\}\}/g));
          for (const match of depMatches) {
            const depId = match[1];
            if (!depId) continue;
            const depIdx = stages.findIndex((s) => s.id === depId);
            if (depIdx === -1 || depIdx >= idx) {
              errors.push(
                `Pipeline stage '${st.id}' depends on output of stage '${depId}' which is not an earlier stage.`,
              );
            } else {
              const depStage = stages[depIdx];
              if (depStage?.on_failure === 'skip') {
                errors.push(
                  `Pipeline stage '${st.id}' depends on output of stage '${depId}', but stage '${depId}' has 'on_failure: skip' and its output may be absent.`,
                );
              }
            }
          }

          // Distinct provider constraints check
          if (st.require_distinct_provider_from) {
            for (const depId of st.require_distinct_provider_from) {
              const depIdx = stages.findIndex((s) => s.id === depId);
              if (depIdx === -1 || depIdx >= idx) {
                errors.push(
                  `Pipeline stage '${st.id}' requires distinct provider from '${depId}' which is not an earlier stage.`,
                );
              } else {
                const depStage = stages[depIdx];
                if (!depStage) continue;
                const currentProviders = new Set(
                  candidates.filter((c) => (c.group ?? 'main') === st.use_group).map((c) => c.provider),
                );
                const depProviders = new Set(
                  candidates.filter((c) => (c.group ?? 'main') === depStage.use_group).map((c) => c.provider),
                );
                if (currentProviders.size > 0 && depProviders.size > 0) {
                  const hasDisjoint = Array.from(currentProviders).some((p) => !depProviders.has(p));
                  if (!hasDisjoint) {
                    errors.push(
                      `Pipeline stage '${st.id}' requires distinct provider from '${depId}', but candidates in group '${st.use_group}' share all providers with group '${depStage.use_group}'.`,
                    );
                  }
                }
              }
            }
          }
        }

        // Bounded revision check
        if (pCfg.revision) {
          if (pCfg.revision.max_revisions > 1) {
            errors.push(
              `Pipeline revision max_revisions (${pCfg.revision.max_revisions}) exceeds system cap of 1.`,
            );
          }
          if (pCfg.revision.target_stage && !seenStageIds.has(pCfg.revision.target_stage)) {
            errors.push(
              `Pipeline revision target_stage '${pCfg.revision.target_stage}' does not exist in stages.`,
            );
          }
        }

        // Worst-case call calculation
        let worstCaseCalls = stages.length;
        for (const st of stages) {
          if (st.output?.type === 'json' && st.on_invalid === 'retry_once') {
            worstCaseCalls += 1;
          }
        }
        if (pCfg.revision && pCfg.revision.max_revisions > 0 && pCfg.revision.target_stage) {
          const targetStage = pCfg.revision.target_stage;
          const targetIdx = stages.findIndex((s) => s.id === targetStage);
          if (targetIdx !== -1) {
            worstCaseCalls += stages.length - targetIdx;
          }
        }
        if (worstCaseCalls > MAX_COMBO_UPSTREAM_CALLS) {
          errors.push(
            `Pipeline worst-case upstream call count (${worstCaseCalls}) exceeds system cap of ${MAX_COMBO_UPSTREAM_CALLS}.`,
          );
        }
      }
    }
  }

  // 4. Policy limits validation
  if (input.policy) {
    const policy = input.policy as Record<string, unknown>;
    const maxAttempts = typeof policy['maxAttempts'] === 'number' ? policy['maxAttempts'] : undefined;
    if (maxAttempts !== undefined && maxAttempts > 10) {
      errors.push(`Policy maxAttempts (${maxAttempts}) exceeds system cap of 10.`);
    }
    const deadlineMs = typeof policy['deadlineMs'] === 'number' ? policy['deadlineMs'] : undefined;
    if (deadlineMs !== undefined && deadlineMs > 300_000) {
      errors.push(`Policy deadlineMs (${deadlineMs}) exceeds system cap of 300,000ms.`);
    }
  }

  // 5. Budget validation (§6.5, Task 11.4)
  if (input.budget) {
    const budget = input.budget as Record<string, unknown>;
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
