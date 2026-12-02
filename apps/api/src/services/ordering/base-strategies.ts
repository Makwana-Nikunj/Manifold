import { contextOptimizedOrderingStrategy } from './context-optimized.js';
import { costOptimizedOrderingStrategy } from './cost-optimized.js';
import { lastKnownGoodOrderingStrategy } from './last-known-good.js';
import { leastInFlightOrderingStrategy } from './least-in-flight.js';
import { p2cOrderingStrategy } from './p2c.js';
import { priorityOrderingStrategy } from './priority.js';
import { roundRobinOrderingStrategy } from './round-robin.js';
import type { OrderingStrategy } from './types.js';
import { weightedOrderingStrategy } from './weighted.js';

const baseStrategies = new Map<string, OrderingStrategy>([
  ['fallback', priorityOrderingStrategy],
  ['priority', priorityOrderingStrategy],
  ['round_robin', roundRobinOrderingStrategy],
  ['weighted', weightedOrderingStrategy],
  ['least_in_flight', leastInFlightOrderingStrategy],
  ['p2c', p2cOrderingStrategy],
  ['last_known_good', lastKnownGoodOrderingStrategy],
  ['context_optimized', contextOptimizedOrderingStrategy],
  ['cost_optimized', costOptimizedOrderingStrategy],
]);

export function createBaseStrategyMap(): Map<string, OrderingStrategy> {
  return new Map(baseStrategies);
}

export function getBaseOrderingStrategy(name: string): OrderingStrategy | undefined {
  return baseStrategies.get(name);
}

export function getFallbackOrderingStrategy(): OrderingStrategy {
  return priorityOrderingStrategy;
}
