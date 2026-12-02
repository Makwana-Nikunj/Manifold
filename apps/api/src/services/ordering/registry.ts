import { createBaseStrategyMap, getFallbackOrderingStrategy } from './base-strategies.js';
import { SmartRulesOrderingStrategy } from './smart.js';
import type { OrderingStrategy } from './types.js';

const strategies = createBaseStrategyMap();

// Register smart strategy with dynamic lookup excluding 'smart' itself to avoid recursion.
strategies.set(
  'smart',
  new SmartRulesOrderingStrategy((name) => (name === 'smart' ? undefined : getOrderingStrategy(name))),
);

export function registerOrderingStrategy(strategy: OrderingStrategy): void {
  strategies.set(strategy.name, strategy);
}

export function getOrderingStrategy(name: string): OrderingStrategy | undefined {
  return strategies.get(name);
}

export { getFallbackOrderingStrategy };
