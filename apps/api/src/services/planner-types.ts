import type { KeyScope } from '@manifold/shared';
import type { ProviderPreset } from '../providers/types.js';
import type { DecryptedAccount } from '../snapshot/manager.js';
import type { Clock } from './clock.js';
import type { Rng } from './rng.js';

export interface RouteCandidate {
  provider: string;
  modelId: string;
  account: DecryptedAccount;
  preset: ProviderPreset;
  group?: string;
  weight?: number | null;
}

export interface RoutePlan {
  type: 'combo' | 'direct';
  canonicalName: string;
  candidates: RouteCandidate[];
  strategy?: string;
  policy: {
    deadlineMs: number;
    maxAttempts: number;
    ttftTimeoutMs: number;
    allowFallback: boolean;
  };
}

export interface PlanOptions {
  now?: number;
  clock?: Clock;
  rng?: Rng;
  noRetryHeader?: boolean;
  keyScope?: KeyScope | null;
  taskHint?: string;
}
