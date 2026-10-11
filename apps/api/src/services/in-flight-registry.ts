/**
 * In-Flight Registry — tracks active request AbortControllers by gateway key ID.
 *
 * §6.9:
 * Revoke: commit revoked_at, then immediately mark the key revoked in the in-memory
 * key map before the admin request returns, and abort every in-flight request for that key
 * (registry Map<keyId, Set<AbortController>>).
 *
 * Race safety: admission registers the request in the in-flight registry first, then
 * re-checks the revoked flag. A request racing with a revoke is therefore either rejected
 * or registered and aborted; none can slip through after the revoke API returns.
 */
export class InFlightRegistry {
  private inFlight = new Map<string, Set<AbortController>>();

  /**
   * Register an in-flight request for a given key ID.
   * Returns an unregister function that MUST be invoked in a finally block.
   */
  public register(keyId: string, controller: AbortController): () => void {
    let set = this.inFlight.get(keyId);
    if (!set) {
      set = new Set();
      this.inFlight.set(keyId, set);
    }
    set.add(controller);

    let unregistered = false;
    return () => {
      if (unregistered) return;
      unregistered = true;
      const currentSet = this.inFlight.get(keyId);
      if (currentSet) {
        currentSet.delete(controller);
        if (currentSet.size === 0) {
          this.inFlight.delete(keyId);
        }
      }
    };
  }

  /**
   * Abort all active requests associated with a key ID.
   * Returns the number of aborted requests.
   */
  public abortAll(keyId: string, reason?: string): number {
    const set = this.inFlight.get(keyId);
    if (!set || set.size === 0) {
      return 0;
    }

    const controllers = Array.from(set);
    this.inFlight.delete(keyId);

    const abortReason = reason ?? 'Gateway key revoked';
    for (const controller of controllers) {
      try {
        controller.abort(abortReason);
      } catch {
        // Abort errors should not prevent aborting other in-flight requests
      }
    }

    return controllers.length;
  }

  /**
   * Number of active in-flight requests for a specific key.
   */
  public getCount(keyId: string): number {
    return this.inFlight.get(keyId)?.size ?? 0;
  }

  /**
   * Total number of active in-flight requests across all keys.
   */
  public getTotalCount(): number {
    let total = 0;
    for (const set of this.inFlight.values()) {
      total += set.size;
    }
    return total;
  }
}

export const defaultInFlightRegistry = new InFlightRegistry();

/**
 * Account In-Flight Registry — tracks active in-flight requests per provider account.
 * Used by least_in_flight and p2c load-balancing strategies (Task 10.3).
 */
export class AccountInFlightRegistry {
  private inFlight = new Map<string, number>();

  public increment(accountId: string): void {
    this.inFlight.set(accountId, (this.inFlight.get(accountId) ?? 0) + 1);
  }

  public decrement(accountId: string): void {
    const cur = this.inFlight.get(accountId) ?? 0;
    if (cur <= 1) {
      this.inFlight.delete(accountId);
    } else {
      this.inFlight.set(accountId, cur - 1);
    }
  }

  public getCount(accountId: string): number {
    return this.inFlight.get(accountId) ?? 0;
  }

  public clear(): void {
    this.inFlight.clear();
  }
}

export const defaultAccountInFlightRegistry = new AccountInFlightRegistry();
