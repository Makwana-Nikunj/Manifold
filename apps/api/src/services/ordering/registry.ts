import { contextOptimizedOrderingStrategy } from './context-optimized.js';
import { costOptimizedOrderingStrategy } from './cost-optimized.js';
import { lastKnownGoodOrderingStrategy } from './last-known-good.js';
import { leastInFlightOrderingStrategy } from './least-in-flight.js';
import { p2cOrderingStrategy } from './p2c.js';
import { priorityOrderingStrategy } from './priority.js';
import { roundRobinOrderingStrategy } from './round-robin.js';
import { smartRulesOrderingStrategy } from './smart.js';
import type { OrderingStrategy } from './types.js';
import { weightedOrderingStrategy } from './weighted.js';

const strategies = new Map<string, OrderingStrategy>();

// Baseline strategies
strategies.set('fallback', priorityOrderingStrategy);
strategies.set('priority', priorityOrderingStrategy);

// Tier 1 Ordering Strategies
strategies.set('round_robin', roundRobinOrderingStrategy);
strategies.set('weighted', weightedOrderingStrategy);
strategies.set('least_in_flight', leastInFlightOrderingStrategy);
strategies.set('p2c', p2cOrderingStrategy);
strategies.set('last_known_good', lastKnownGoodOrderingStrategy);
strategies.set('context_optimized', contextOptimizedOrderingStrategy);
strategies.set('cost_optimized', costOptimizedOrderingStrategy);
strategies.set('smart', smartRulesOrderingStrategy);

export function registerOrderingStrategy(strategy: OrderingStrategy): void {
  strategies.set(strategy.name, strategy);
}

export function getOrderingStrategy(name: string): OrderingStrategy | undefined {
  return strategies.get(name);
}

export function getFallbackOrderingStrategy(): OrderingStrategy {
  return priorityOrderingStrategy;
}
