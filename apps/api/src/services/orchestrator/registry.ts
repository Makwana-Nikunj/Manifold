import { defaultParallelCompareOrchestrator } from './parallel.js';
import { defaultSynthesisOrchestrator } from './synthesis.js';
import { defaultPipelineOrchestrator } from './pipeline.js';
import type { Orchestrator } from './types.js';

export class OrchestratorRegistry {
  private orchestrators = new Map<string, Orchestrator>();

  constructor() {
    this.register(defaultParallelCompareOrchestrator);
    this.register(defaultSynthesisOrchestrator);
    this.register(defaultPipelineOrchestrator);
  }

  public register(orch: Orchestrator): void {
    this.orchestrators.set(orch.name, orch);
  }

  public get(name: string): Orchestrator | undefined {
    return this.orchestrators.get(name);
  }

  public has(name: string): boolean {
    return this.orchestrators.has(name);
  }
}

export const defaultOrchestratorRegistry = new OrchestratorRegistry();

export function isOrchestratorStrategy(strategy?: string | null): boolean {
  if (!strategy) return false;
  return defaultOrchestratorRegistry.has(strategy);
}
