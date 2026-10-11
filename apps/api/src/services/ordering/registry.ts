import { priorityOrderingStrategy } from './priority.js';
import type { OrderingStrategy } from './types.js';

const strategies = new Map<string, OrderingStrategy>();

// Register baseline fallback and priority strategies
strategies.set('fallback', priorityOrderingStrategy);
strategies.set('priority', priorityOrderingStrategy);

export function registerOrderingStrategy(strategy: OrderingStrategy): void {
  strategies.set(strategy.name, strategy);
}

export function getOrderingStrategy(name: string): OrderingStrategy | undefined {
  return strategies.get(name);
}

export function getFallbackOrderingStrategy(): OrderingStrategy {
  return priorityOrderingStrategy;
}
