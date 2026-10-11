# ADR 0002: Multi-Strategy Combos, Orchestration, and Budget Controls

## Status

Accepted

## Context

In Manifold v1.0.0 (Phases 1–6), routing was strictly prioritized fallback chains (`priority`) evaluated against a cached `ConfigSnapshot`. While robust and low-overhead, multi-provider operations benefit from advanced traffic distribution (round-robin, weighted, least-in-flight), cost optimization, and multi-call workflows (parallel comparison, multi-model synthesis, sequential review pipelines).

Earlier master plan decisions deferred or excluded parallel execution, token budgeting, cost estimation, and embeddings. As articulated in [`personal_ai_gateway_extension_plan.md`](file:///c:/Users/mniku/Desktop/Manifold/personal_ai_gateway_extension_plan.md), these features are now formally scoped across tiered phases (Phases 8–14) while strictly preserving all original safety, memory, and zero-DB-hot-path invariants.

## Architecture Inventory (Real Codebase Mapping)

An audit of the current v1.0.0 implementation maps directly to the extension components:

| Extension Component | Current Implementation in Codebase | Extension Role |
| :--- | :--- | :--- |
| **Pure Planner** | [`apps/api/src/services/planner.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/src/services/planner.ts) (`planCandidates`) | Pluggable `OrderingStrategy` hook for Tier 1 strategies |
| **Executor / Hot Path** | [`apps/api/src/routes/v1/index.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/src/routes/v1/index.ts) | Retains single-model & fallback routing; orchestrators live in separate executors |
| **Attempt Dispatch** | [`apps/api/src/providers/openai-compat-adapter.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/src/providers/openai-compat-adapter.ts) | Encapsulate into shared `AttemptRunner` primitive |
| **Snapshot Manager** | [`apps/api/src/snapshot/manager.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/src/snapshot/manager.ts) | Extends to cache combo strategy configs and model pricing |
| **Usage Buffer** | [`apps/api/src/services/usage-buffer.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/src/services/usage-buffer.ts) | Expands capacity to buffer `usage_events` and granular `usage_steps` |
| **Presets Registry** | [`apps/api/src/providers/presets.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/src/providers/presets.ts) | Extended with rich capabilities, rate-limit scopes, and data policy notes |
| **In-Flight Registry** | [`apps/api/src/services/in-flight-registry.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/src/services/in-flight-registry.ts) | Exposes per-account in-flight counters for `least_in_flight` and `p2c` |
| **Contract Suite** | [`apps/api/test/contract/contract.test.ts`](file:///c:/Users/mniku/Desktop/Manifold/apps/api/test/contract/contract.test.ts) | Golden fixture gate to guarantee zero regression on single-model paths |

## Decision

1. **Two-Layer Engine Architecture:**
   - **Layer 1: Ordering Strategies** (`round_robin`, `weighted`, `least_in_flight`, `p2c`, `last_known_good`, `cost_optimized`, `context_optimized`, `smart`): Pure functions of candidates, state, and request metadata returning an ordered target list. They run on the existing zero-allocation fallback executor with streaming zero-token fallback.
   - **Layer 2: Multi-Call Orchestrators** (`parallel_compare`, `synthesis`, `pipeline`): Distinct execution pipelines using the shared `AttemptRunner` primitive. Multi-call endpoints emit a documented run schema or aggregate completions.

2. **Strict Invariants Preserved:**
   - **I-1:** Public single-model routes (`/v1/chat/completions`, `/v1/models`) and responses remain 100% OpenAI compatible with zero breaking changes.
   - **I-2:** Zero database I/O on the inference request path. All strategy state (counters, cursors, budgets) resides in memory.
   - **I-3:** Hard system-level bounds on concurrency (32), fan-out (max 4), pipeline stages (max 5), attempts, deadlines, and buffer sizes.
   - **I-4:** Orchestrators never invoke adapters directly; all upstream calls pass through `AttemptRunner`.
   - **I-5:** No prompt or completion persistence; usage tracking records metadata only.
   - **I-6:** Unknown prices or tokens stay explicitly `null` (never fabricated).
   - **I-7:** Expand-only database migrations.
   - **I-8:** Single-instance assumption remains documented.

3. **Explicit Non-Goals (Rejected):**
   - No scraping, unofficial web-session token spoofing, or TLS fingerprint evasion.
   - No opaque multi-factor "auto-scoring" algorithms. Smart routing uses explicit user-defined rules.
   - No recursive/nested combos (`combos` cannot target other `combos`).

## Consequences

- Existing tests continue to pass unconditionally; new features remain gated behind `ENABLE_NEW_STRATEGIES` until verified.
- Clear separation between lightweight single-call routing and heavier multi-call orchestration.
- Budgeting avoids financial surprises without fabricating inaccurate token costs.
