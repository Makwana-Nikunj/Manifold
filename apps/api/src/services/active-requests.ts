import { EventEmitter } from 'node:events';

export interface ActiveServingRequest {
  id: string;
  provider: string;
  model: string;
  startedAt: number;
  tokensIn?: number | null;
  tokensOut?: number | null;
  ttftMs?: number | null;
  status: 'serving' | 'streaming' | 'completed' | 'error';
  updatedAt: number;
}

class ActiveRequestTracker extends EventEmitter {
  private activeMap = new Map<string, ActiveServingRequest>();
  private recentList: ActiveServingRequest[] = [];

  public startRequest(info: {
    id: string;
    provider: string;
    model: string;
    tokensIn?: number | null;
    ttftMs?: number | null;
  }): ActiveServingRequest {
    const rawProvider = (info.provider || 'openrouter').toLowerCase();
    // Normalize provider to match standard presets
    let normalizedProvider = rawProvider;
    if (rawProvider.includes('openrouter')) normalizedProvider = 'openrouter';
    else if (rawProvider.includes('antigravity')) normalizedProvider = 'antigravity';
    else if (rawProvider.includes('nvidia') || rawProvider.includes('nim')) normalizedProvider = 'nvidia';
    else if (rawProvider.includes('cursor')) normalizedProvider = 'cursor';
    else if (rawProvider.includes('kilo')) normalizedProvider = 'kilocode';
    else if (rawProvider.includes('1min') || rawProvider.includes('onemin')) normalizedProvider = 'onemin';
    else if (rawProvider.includes('opencode')) normalizedProvider = 'opencode';

    const item: ActiveServingRequest = {
      id: info.id,
      provider: normalizedProvider,
      model: info.model,
      startedAt: Date.now(),
      tokensIn: info.tokensIn ?? 0,
      tokensOut: 0,
      ttftMs: info.ttftMs ?? null,
      status: 'serving',
      updatedAt: Date.now(),
    };
    this.activeMap.set(info.id, item);
    this.emitChange();
    return item;
  }

  public updateRequest(id: string, delta: { tokensOut?: number | null; ttftMs?: number | null }) {
    const existing = this.activeMap.get(id);
    if (!existing) return;
    if (delta.tokensOut !== undefined) existing.tokensOut = delta.tokensOut;
    if (delta.ttftMs !== undefined) existing.ttftMs = delta.ttftMs;
    existing.updatedAt = Date.now();
    this.emitChange();
  }

  public finishRequest(
    id: string,
    status: 'completed' | 'error' = 'completed',
    finalData?: { tokensOut?: number | null },
  ) {
    const existing = this.activeMap.get(id);
    if (!existing) return;
    existing.status = status;
    if (finalData?.tokensOut !== undefined) existing.tokensOut = finalData.tokensOut;
    existing.updatedAt = Date.now();
    this.activeMap.delete(id);

    // Keep in recent list for smooth visual transition
    this.recentList.unshift(existing);
    if (this.recentList.length > 20) this.recentList.pop();

    this.emitChange();
  }

  public getActive(): ActiveServingRequest[] {
    const now = Date.now();
    for (const [id, req] of this.activeMap.entries()) {
      if (now - req.startedAt > 120_000) {
        this.activeMap.delete(id);
      }
    }
    return Array.from(this.activeMap.values());
  }

  public getRecent(): ActiveServingRequest[] {
    const now = Date.now();
    return this.recentList.filter((r) => now - r.updatedAt < 10_000);
  }

  private emitChange() {
    this.emit('change', {
      active: this.getActive(),
      recent: this.getRecent(),
    });
  }
}

export const activeRequestTracker = new ActiveRequestTracker();
