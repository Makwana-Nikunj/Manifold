import { ErrorCode } from '@manifold/shared';
import { GatewayError } from '../../middleware/gateway-error.js';
import { estimateInputTokens } from '../context-estimate.js';
import type { RouteCandidate } from '../planner-types.js';
import { getBaseOrderingStrategy, getFallbackOrderingStrategy } from './base-strategies.js';
import type { OrderingStrategy, StrategyContext } from './types.js';

export interface SmartRuleWhen {
  requires?: string[];
  input_tokens_estimate?: {
    gte?: number;
    lte?: number;
    gt?: number;
    lt?: number;
  };
  task?: string[];
}

export interface SmartRule {
  id: string;
  when: SmartRuleWhen;
  use_group: string;
  ordering?: string;
  then_fallback_group?: string;
}

export interface SmartStrategyConfig {
  rules?: SmartRule[];
  default?: {
    use_group: string;
    ordering?: string;
  };
  allowed_tasks?: string[];
}

function checkRequires(requires: string[], context: StrategyContext): boolean {
  for (const req of requires) {
    if (req === 'tools') {
      if (!context.request.tools || context.request.tools.length === 0) return false;
    } else if (req === 'vision') {
      // Check for image_url parts in messages
      let hasImage = false;
      const msgs = context.request.messages as Array<{ content?: unknown }>;
      for (const msg of msgs) {
        if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (part && typeof part === 'object' && (part as { type?: string }).type === 'image_url') {
              hasImage = true;
              break;
            }
          }
        }
        if (hasImage) break;
      }
      if (!hasImage) return false;
    } else if (req === 'json') {
      const respFormat = context.request.response_format as { type?: string } | undefined;
      if (respFormat?.type !== 'json_object') return false;
    }
  }
  return true;
}

/**
 * Smart Rules Engine Ordering Strategy (Task 10.8).
 * Pure first-match rules engine over capabilities, size estimates, declared tasks, and target groups.
 * Validates x-gateway-task header against allowed_tasks.
 */
export class SmartRulesOrderingStrategy implements OrderingStrategy {
  readonly name = 'smart';

  constructor(
    private readonly resolveStrategy: (name: string) => OrderingStrategy | undefined = getBaseOrderingStrategy,
  ) {}

  orderCandidates(
    candidates: RouteCandidate[],
    context: StrategyContext,
  ): RouteCandidate[] {
    const config = (context.strategyConfig || {}) as SmartStrategyConfig;
    const taskHint = context.taskHint;

    // Validate declared task against allowed_tasks if configured
    if (taskHint && config.allowed_tasks && Array.isArray(config.allowed_tasks)) {
      if (!config.allowed_tasks.includes(taskHint)) {
        throw new GatewayError({
          code: ErrorCode.INVALID_REQUEST,
          message: `Task '${taskHint}' is not allowed for combo '${context.comboName ?? 'smart'}'. Allowed tasks: ${config.allowed_tasks.join(', ')}`,
          status: 400,
        });
      }
    }

    const estimatedTokens = estimateInputTokens(context.request);
    let matchedRule: SmartRule | null = null;

    if (Array.isArray(config.rules)) {
      for (const rule of config.rules) {
        let matches = true;

        // 1. Capability requirements check
        if (rule.when.requires && rule.when.requires.length > 0) {
          if (!checkRequires(rule.when.requires, context)) {
            matches = false;
          }
        }

        // 2. Token estimate range check
        if (matches && rule.when.input_tokens_estimate) {
          const limits = rule.when.input_tokens_estimate;
          if (limits.gte !== undefined && estimatedTokens < limits.gte) matches = false;
          if (limits.lte !== undefined && estimatedTokens > limits.lte) matches = false;
          if (limits.gt !== undefined && estimatedTokens <= limits.gt) matches = false;
          if (limits.lt !== undefined && estimatedTokens >= limits.lt) matches = false;
        }

        // 3. Task check
        if (matches && rule.when.task && rule.when.task.length > 0) {
          if (!taskHint || !rule.when.task.includes(taskHint)) {
            matches = false;
          }
        }

        if (matches) {
          matchedRule = rule;
          break; // First match wins
        }
      }
    }

    let targetGroup: string;
    let strategyForGroup: string;
    let fallbackGroup: string | undefined;

    if (matchedRule) {
      targetGroup = matchedRule.use_group;
      strategyForGroup = matchedRule.ordering ?? 'priority';
      fallbackGroup = matchedRule.then_fallback_group;
    } else {
      targetGroup = config.default?.use_group ?? 'main';
      strategyForGroup = config.default?.ordering ?? 'priority';
    }

    // Filter candidates by group
    let groupCandidates = candidates.filter((c) => (c.group ?? 'main') === targetGroup);

    if (groupCandidates.length === 0 && fallbackGroup) {
      groupCandidates = candidates.filter((c) => (c.group ?? 'main') === fallbackGroup);
    }

    if (groupCandidates.length === 0) {
      // If group has no candidates and no fallback group, throw reasoned error
      if (matchedRule) {
        throw new GatewayError({
          code: ErrorCode.ALL_CANDIDATES_FAILED,
          message: `No eligible provider accounts available in target group '${targetGroup}' matched by rule '${matchedRule.id}'`,
          status: 502,
        });
      }

      // Default fallback: if default group had no matches, preserve existing candidates
      groupCandidates = candidates;
    }

    const subStrategy = this.resolveStrategy(strategyForGroup) ?? getFallbackOrderingStrategy();
    return subStrategy.orderCandidates(groupCandidates, context);
  }
}

export const smartRulesOrderingStrategy = new SmartRulesOrderingStrategy();
