# Personal AI Gateway — Extension Plan v1
## Providers, Combo Engine, and Routing Strategies (Phases 8–14)

This plan extends the working gateway described in `personal_ai_gateway_master_plan.md`. It refines the "Additional Task: Implement Combo and Multi-Provider Features" brief into a staged, testable plan that fits the existing architecture and rules.

**Contents**

1. Status, assumptions, and what this document is not
2. Review of the original task: what changed and why
3. Goals, scope tiers, and non-goals
4. Invariants that must not break
5. Strategy catalog and decisions (including OmniRoute-inspired strategies)
6. Architecture of the extension
7. Implementation rules (additions)
8. Phase-by-phase implementation (Phases 8–14)
9. Testing strategy and traceability to the original test list
10. Risks
11. Definition of done and reporting rule
12. Required amendments to the master plan
13. Appendix: configuration and response examples, new error codes

---

## 1. Status, assumptions, and what this document is not

- **Baseline:** the existing gateway works as specified in the master plan (phases 0–6 complete). Module names below (`services/router`, `providers/presets`, `services/snapshot`, `services/usage`, `tests/contract`) come from that plan. **I have not seen your actual code**, so Phase 8 starts with an inventory that maps these names to what really exists. Where your code differs, adjust the plan, not the invariants.
- **OmniRoute:** what I know of it comes from its public README and strategy-guide summaries, not from reading its source. Those sources report different strategy counts across versions and forks (roughly 13 to 19), so treat it as inspiration and verify any specific behavior against the version you compare with.
- **This is a plan, not a result.** It makes no claim that anything is implemented or tested. Section 11 requires that completion be reported from actual command output.

---

## 2. Review of the original task: what changed and why

| # | Finding in the original task | Refinement in this plan |
|---|---|---|
| 1 | Eight strategies, provider expansion, budgets, RAG, and a dashboard in one task is too large to deliver or verify safely | Split into tiers and seven phases; each phase ships and is dogfooded before the next (§3, §8) |
| 2 | The task reverses decisions in the master plan (parallel execution, budgets, cost estimation, round-robin, embeddings were out of scope or evidence-gated) without saying so | Record the reversal in ADR-002, list required master-plan amendments (§12), and keep every invariant (§4) |
| 3 | It says "expand providers" but contains no provider plan | Dedicated provider-expansion design and Phase 9, with an onboarding checklist, a conformance harness, and a verified-capability matrix (§6.13) |
| 4 | It lists "strategies" that are really two different things: ways to **order** candidates and ways to **orchestrate** several calls | Two layers: ordering strategies plug into the existing pure planner; orchestrators are separate executors built on one shared attempt primitive (§6.1) |
| 5 | "Avoid recursive combos unless cycle detection exists" leaves the hardest case open | v1 forbids nested combos entirely: targets are provider/account/model only (§6.8). Cycle detection becomes necessary only if nesting is added later |
| 6 | Budgets require prices, but prices must not be fabricated, and the gateway has no tokenizer | Manual pricing records with an explicit *unknown* state, conservative upper-bound pre-flight estimates labeled as estimates, reservation-based ledger, and a defined policy for unknown prices (§6.5, §6.6) |
| 7 | Multi-call strategies multiply upstream usage per client request, which breaks per-key rate limits and the concurrency cap | Rate limits charge planned upstream calls; slots are acquired all-or-nothing; hard system caps on fan-out, stages, and total calls (§6.4) |
| 8 | Parallel results cannot be an OpenAI `chat.completion` | Separate run endpoint with a documented schema; strategy-specific streaming matrix (§6.2, §6.7, §13) |
| 9 | "Consensus" invites false confidence | Reframed as synthesis: no confidence or "agreement means correct" fields; contributors are listed; inputs are treated as untrusted (§5, §8 Phase 12) |
| 10 | Pipeline "input/output contracts" are unspecified | Concrete stage schema: role, target group, template inputs, text or schema-validated JSON output, per-stage limits, and a bounded revision loop (§6.3) |
| 11 | The RAG item assumes a vector store, ingestion, and embedding-space safety that the gateway does not have | Gated Phase 13 with embedding-space pinning, per-collection model lock, and strict data-handling rules (§6.14) |
| 12 | Counters, cursors, and budgets are in memory in a single-instance design that restarts | Hydrate spend windows from persisted usage at boot; label limits approximate across restarts; keep the hot path free of database reads (§6.4) |
| 13 | Chasing OmniRoute parity (hundreds of providers, auto-scoring, OAuth/subscription access, TLS stealth, geo-block proxies) would add legal, security, and maintenance risk | Curated provider set, explicit non-goals, and a strategy catalog with accept/defer/reject decisions (§3, §5) |
| 14 | Test list is good but misses budget races, abort propagation in fan-out, template injection, migration backfill, and restart hydration | Added to the test plan with deterministic RNG and fake clock (§9) |
| 15 | "Report actual results" is an instruction to an implementer, not something a plan can assert | Verification gates require recorded command output per phase (§11) |

---

## 3. Goals, scope tiers, and non-goals

### 3.1 Goals

- Add more providers safely through presets and a conformance harness.
- Add reusable **virtual models** (combos) with several strategies, exposed through the existing OpenAI-compatible endpoint whenever the result is a single compatible response.
- Add bounded cost and budget controls that never invent numbers.
- Keep ordinary single-model requests, public routes, and response formats unchanged.

### 3.2 Scope tiers

| Tier | Contents | Result shape | Phases |
|---|---|---|---|
| **1: Ordering** (single result, hot-path safe) | fallback (exists), round-robin, weighted, least-in-flight, power-of-two-choices, last-known-good, cost-optimized, context-optimized, smart routing by explicit rules | Normal `chat.completion` | 10 |
| **2: Budgets and cost** | Pricing records, cost estimates, per-request and windowed budgets, per-step usage | Metadata only | 11 |
| **3: Orchestration** (several upstream calls per request) | Parallel comparison, synthesis, sequential pipeline, coding review preset | Synthesis and pipeline: normal `chat.completion`. Parallel comparison: run endpoint | 12 |
| **4: RAG** (gated by real need) | Embeddings endpoint, collections, retrieval, RAG combo | Normal `chat.completion` | 13 |
| **Cross-cutting** | Provider expansion, dashboard, hardening | n/a | 9, each phase, 14 |

### 3.3 Non-goals (explicitly rejected)

- Reverse-engineered subscription or OAuth access to consumer products, TLS-fingerprint spoofing, geo-block circumvention proxies, or scraping web UIs. These carry terms-of-service, legal, and security risk.
- Hundreds of providers. Start curated; add only with a conformance suite.
- Opaque multi-factor "auto" scoring. It is hard to test and explain; explicit rules are the supported smart-routing model.
- Nested combos, user-defined code in combos, or any execution of tools or generated code by the gateway.
- Claims of correctness from model agreement.

---

## 4. Invariants that must not break

| ID | Invariant | How it is protected |
|---|---|---|
| I-1 | Public routes and response formats for single-model requests are unchanged | Golden contract fixtures (`tests/contract`) captured in Phase 8 and run unchanged in CI |
| I-2 | No database I/O on the request path (master plan R-1) | Ledger, counters, and cursors are in memory; persistence is buffered |
| I-3 | Everything is bounded: fan-out, stages, calls, retries, concurrency, deadlines, buffers | System-level caps that combos cannot raise (§6.4) |
| I-4 | Adapters own provider authentication and protocol; orchestration never calls an adapter directly | Orchestrators use only the shared `AttemptRunner` (R-35) |
| I-5 | Prompts and completions are not stored or logged by default | Per-step usage records contain metadata only |
| I-6 | Unknown cost or token counts stay unknown (null), never estimated silently | Explicit `cost_basis` field and UI "unknown" state |
| I-7 | Migrations are expand-only and backward compatible with running code | Phase 8 migration plus rollback-safe feature flag |
| I-8 | Single-instance assumption stays documented | Limits and counters are approximate across restarts and unsupported across instances |

---

## 5. Strategy catalog and decisions

**Two classes.** *Ordering strategies* return an ordered candidate list that the existing fallback executor walks, so every ordering strategy automatically gets fallback, cooldowns, and deadlines. *Orchestrators* make several upstream calls and combine them.

| Strategy | Class | Tier | Decision | Notes |
|---|---|---|---|---|
| `priority` (fallback chain) | Ordering | 1 | **Exists** | Baseline; behavior must not change |
| `round_robin` | Ordering | 1 | **Build** | Per-combo cursor over *eligible* targets; advances once per request, not per attempt |
| `weighted` | Ordering | 1 | **Build** | Smooth weighted round-robin (deterministic, testable); integer weights 1–1000 |
| `least_in_flight` | Ordering | 1 | **Build** | Uses in-memory in-flight counters; ties broken by round-robin |
| `p2c` (power of two choices) | Ordering | 1 | **Build** | Picks two eligible targets with an injectable RNG, chooses the lower in-flight |
| `last_known_good` | Ordering | 1 | **Build** | Moves the last successful target to the front while eligible; decays after a TTL so it never pins |
| `cost_optimized` | Ordering | 1 | **Build** | Ascending known expected cost; unknown-price targets last (or excluded when a budget is set) |
| `context_optimized` | Ordering | 1 | **Build** (own definition) | Best-fit by `context_limit` against the estimated input; unknown limits last |
| `smart` (explicit rules) | Ordering | 1 | **Build** | First-match rules over capabilities, size estimate, declared task, and constraints (§6.3) |
| `parallel_compare` | Orchestrator | 3 | **Build** | Run endpoint only; bounded fan-out |
| `synthesis` | Orchestrator | 3 | **Build** | Candidates plus a synthesis model; never labeled "consensus" |
| `pipeline` | Orchestrator | 3 | **Build** | Bounded linear stages with explicit contracts |
| `coding_review` | Preset | 3 | **Build** | A pipeline template, not new engine code |
| `rag` | Orchestrator | 4 | **Gated** | Needs embeddings and a vector store (§6.14) |
| `fill_first` | Ordering | n/a | Skip | Equivalent to priority plus cooldowns |
| `random` / `strict_random` | Ordering | n/a | Defer | Weighted covers it; add only on demand |
| session stickiness | Ordering | n/a | **Defer** | Useful for provider prompt caches; revisit with evidence |
| `reset_aware`, `context_relay` | Ordering | n/a | Defer | Needs reliable quota data or conversation summarization |
| auto-combo multi-factor scoring | Ordering | n/a | **Reject** | Opaque and hard to test |
| subscription/OAuth tiers, TLS stealth, region proxies | n/a | n/a | **Reject** | See non-goals |

---

## 6. Architecture of the extension

### 6.1 Two layers on top of the existing router

```
 Request (model = combo/<name>)
        │
        ▼
  Virtual-model resolver ──► Combo config (from ConfigSnapshot, validated at save)
        │
        ├─ strategy class = ordering ───────────────┐
        │     Planner.order(ctx, eligible)          │
        │       OrderingStrategy (pure, no I/O)     ▼
        │                                  Existing fallback executor
        │                                  (deadlines, cooldowns, commit rules)
        │                                           │
        └─ strategy class = orchestrator ───────┐   │
              Orchestrator.run(ctx, signal)     │   │
                (parallel / synthesis /         ▼   ▼
                 pipeline / rag)            AttemptRunner.call(target, request, opts)
                                              │   adapter call + classify + cooldown
                                              │   + timeouts + budget reservation
                                              ▼   + per-step usage record
                                        ProviderAdapter (unchanged)
```

```ts
interface OrderingStrategy {
  id: string;
  // Pure given injected state: rng, clock, counters, pricing. No I/O.
  order(ctx: PlanContext, eligible: Candidate[]): Candidate[];
}

interface Orchestrator {
  id: string;
  run(ctx: RunContext, signal: AbortSignal): Promise<RunResult>;
}
```

`PlanContext` carries the request's required capabilities and parameters, body size and estimated input tokens (upper bound), the declared task hint, key ID, health and counter snapshots, pricing, `now`, and `rng`.

### 6.2 Virtual-model resolver and result shapes

- `combo/<name>` keeps resolving as today. The resolver reads the combo's `strategy` and picks the ordering or orchestrator path. Direct `provider/model` requests are untouched.
- **Single-result strategies** (all ordering strategies, synthesis, pipeline, RAG) return a normal OpenAI `chat.completion` through `POST /v1/chat/completions`.
- **Multi-result strategies** (`parallel_compare`) are **not** served through `/v1/chat/completions`. That route returns `400 combo_requires_run_endpoint` naming the right endpoint. They use `POST /gateway/v1/combos/{name}/run`, which returns the `gateway.combo.run` schema (§13).
- `GET /v1/models` lists single-result combos as `combo/<name>`. `GET /gateway/v1/combos` lists all combos with `strategy`, `result_type` (`chat_completion` or `combo_run`), and requirements, so clients can discover what to call.
- Response headers on single-result combos: the existing `x-request-id`, `x-gateway-provider`, `x-gateway-model`, and `x-gateway-attempts`, plus `x-gateway-combo` and `x-gateway-steps` (number of upstream calls made). Full per-step detail is in usage records and the run endpoint, not in headers.
- Combos are scoped by gateway-key scope exactly like today.

### 6.3 Combo configuration

Common shape (full examples in §13). Strategy-specific settings live in `strategy_config`, a Zod discriminated union keyed by `strategy`, with a `schema_version` for future migrations.

| Field | Meaning |
|---|---|
| `name` | Unique virtual-model name (exposed as `combo/<name>`); ID is separate and immutable |
| `enabled` | Disabled combos are hidden from `/v1/models` and return `404 model_not_found` to clients |
| `strategy` | One of the catalog IDs above |
| `targets` | Rows of `{ provider, account_id?, model_id, group, position, weight?, settings }`. `account_id` null means "any enabled account of that provider" ordered by account priority |
| `requirements` | Required capabilities (`tools`, `vision`, `json`), minimum context, and `allow_unknown_capabilities` |
| `limits` | `deadline_ms`, `max_attempts`, `attempt_timeout_ms`, `ttft_timeout_ms`, `max_concurrency` (per combo), `allow_fallback` |
| `budget` | Per-request and windowed limits, and `on_unknown_price` (§6.5) |
| `strategy_config` | Strategy-specific configuration |

**Groups.** All targets live in one table; the `group` column (default `main`) lets strategies refer to named subsets: smart-routing rule outcomes, pipeline stage targets, the participants and the synthesizer of a synthesis combo.

**Smart routing rules** (`strategy = smart`):

```json
"strategy_config": {
  "rules": [
    { "id": "vision",  "when": { "requires": ["vision"] },                "use_group": "vision-models",  "ordering": "priority" },
    { "id": "long",    "when": { "input_tokens_estimate": { "gte": 24000 } }, "use_group": "long-context", "ordering": "context_optimized" },
    { "id": "coding",  "when": { "task": ["coding"] },                    "use_group": "coders",         "ordering": "weighted" }
  ],
  "default": { "use_group": "main", "ordering": "priority" },
  "allowed_tasks": ["coding", "chat", "summarize"]
}
```

- First matching rule wins; no match uses `default`; if the chosen group has no eligible target the request fails with a reasoned error (no silent widening to other groups unless the rule says `then_fallback_group`).
- `task` comes only from the explicit `x-gateway-task` header (validated against `allowed_tasks`) or a key-level default. **The gateway does not classify prompt content.**
- `input_tokens_estimate` is a heuristic: body bytes divided by a configurable `chars_per_token` (default 3), always labeled an estimate. It is a routing hint, not a measurement.
- Every evaluation can be previewed with the explain endpoint (§6.11) without calling upstream.

**Pipeline stage contract** (`strategy = pipeline`):

```json
"strategy_config": {
  "stages": [
    { "id": "plan",   "role": "planner",   "use_group": "planners",
      "input": "{{messages}}",
      "system": "Produce a numbered plan. Output JSON matching the schema.",
      "output": { "type": "json", "schema": { "type": "object", "required": ["steps"], "properties": { "steps": { "type": "array", "items": { "type": "string" } } } } },
      "max_tokens": 800, "timeout_ms": 20000, "on_failure": "fail" },
    { "id": "build",  "role": "generator", "use_group": "coders",
      "input": "{{messages}}\n\nPlan:\n{{stage.plan.output}}",
      "output": { "type": "text" }, "max_tokens": 4000, "timeout_ms": 45000, "on_failure": "fail" },
    { "id": "review", "role": "reviewer",  "use_group": "reviewers", "require_distinct_provider_from": ["build"],
      "input": "Review this work for defects.\n\n{{stage.build.output}}",
      "output": { "type": "json", "schema": { "type": "object", "required": ["verdict", "issues"] } },
      "max_tokens": 1200, "timeout_ms": 30000, "on_failure": "skip" }
  ],
  "revision": { "max_revisions": 1, "when": "stages.review.output.verdict == 'revise'", "target_stage": "build" },
  "final": "build"
}
```

- Linear stages only; at most 5 stages; at most 1 bounded revision loop (the revision condition is a restricted comparison, not code).
- Templating is **substitution only** (`{{messages}}`, `{{stage.<id>.output}}`); there is no expression evaluation, no includes, and substituted content is treated as untrusted data.
- `json` outputs are parsed and validated; on invalid output the stage retries once with a repair instruction if `on_invalid: retry_once`, otherwise fails with `invalid_stage_output`.
- `on_failure` is `fail`, `skip` (stage output becomes absent and later stages must not depend on it; validated at save), or `use_group` (fallback group).

**Synthesis** (`strategy = synthesis`): participants group `candidates` (fan-out ≤ 5), synthesizer group `synthesizer`, template version, `max_candidate_chars` per candidate (truncated with a visible marker), `min_successes` (default 2), and `on_synthesis_failure` (`fail` or `return_best_effort` which returns the first successful candidate with `x-gateway-degraded: synthesis_failed`). Candidates are presented to the synthesizer under anonymous labels in randomized order, as untrusted text. The response never contains a confidence or consensus-correctness field.

**Coding review preset:** a pipeline template (generator, then reviewer with `require_distinct_provider_from: ["generate"]`, JSON verdict with severity-tagged issues, one bounded revision). The gateway never executes the generated code. Review is advisory: different models can share blind spots.

### 6.4 Concurrency, caps, state, and rate limits

**System-level hard caps** (environment-configured, never overridable by a combo):

| Cap | Default |
|---|---|
| `MAX_COMBO_FANOUT` (parallel/synthesis participants) | 5 |
| `MAX_PIPELINE_STAGES` | 5 |
| `MAX_UPSTREAM_CALLS_PER_REQUEST` (worst case, including revisions and fallback attempts) | 8 |
| `MAX_COMBO_DEADLINE_MS` | 180000 (verify platform request-time limits before raising) |
| Existing `MAX_UPSTREAM_CONCURRENCY` | 32 (unchanged) |

Validation rejects a combo whose **worst-case** call count exceeds the cap, at save time.

**Slots.** A fan-out acquires all the slots it needs **all-or-nothing** from the global semaphore (and the combo's own semaphore if set). If it cannot, it fails fast with `429 overloaded` and `Retry-After`. Partial acquisition is never allowed, which prevents two fan-outs from deadlocking each other.

**Per-key rate limit.** The token bucket is charged the **planned upstream call count** (worst case), not one unit per client request, so a 5-model combo cannot multiply a key's real consumption. Unused units are not refunded.

**Deadlines and abort.** One request-level deadline and `AbortController` with a child controller per step; client disconnect or deadline aborts every in-flight step and releases all slots and reservations in `finally`. Step timeouts are `min(step timeout, remaining)`. No step starts when less than the minimum attempt budget remains.

**In-memory state** (single instance, resets on restart): round-robin cursors, weighted-selection state, in-flight counters, last-known-good pointers, cooldowns, and the budget ledger.

**Budget ledger hydration.** At boot, windowed spend and token totals are recomputed with one SQL aggregate over persisted usage (`cost_charge` per window), so a restart does not zero a daily budget. Because the usage buffer is bounded and may drop oldest rows, windowed budgets are **approximate and documented as such**; per-request budgets are exact because they are enforced inside the request.

**Cooldown scope.** The existing account cooldown becomes scope-aware: presets declare `rateLimitScope` as `model` or `account`. A `429` on a model-scoped provider cools only `(account, model)`; auth failures and connection-level errors always cool the whole account. `Retry-After` and provider reset headers continue to set the duration.

### 6.5 Pricing and cost

- Pricing is **manual data** on the model record: `price_input_per_mtok`, `price_output_per_mtok`, `price_currency`, `price_source`, `price_updated_at`, plus `max_output_tokens`. There are no bundled or scraped price lists.
- **Unknown versus free:** `null` means unknown; `0` means known free. The dashboard shows them differently and cost totals report the count of unknown-priced calls.
- **Actual cost** = provider-reported prompt and completion tokens times known prices; otherwise `null` with `cost_basis = unknown`.
- **Pre-flight upper bound** = (estimated input tokens upper bound × input price) + (effective `max_tokens` × output price), where effective `max_tokens` is the request's value or the model's `max_output_tokens`. If either price or the output bound is unknown, the pre-flight bound is unknown. It is always labeled an estimate.
- **Budget policy:** `on_unknown_price` is `block` (default when any budget is set; the step is not started), or `allow_and_flag` (explicit opt-in; the call proceeds, is flagged, and is excluded from currency totals). Saving a budgeted combo whose targets lack prices warns or errors according to this setting.
- **Token budgets** (`max_tokens_per_request`, window token caps) work without pricing, because providers report token counts.

### 6.6 Budget enforcement

Reserve before spend, reconcile after:

1. Before each step (and for all steps of a fan-out together), compute the pre-flight upper bound and call `ledger.reserve(amount)`. If `spent + reserved + amount` exceeds the per-request or window limit, do not start the work and return `request_exceeds_budget` (per request, `400`) or `budget_exceeded` (window, `429` with `Retry-After` at window reset).
2. On completion, `ledger.commit(actual)` replaces the reservation. If actual cost is unknown, the reservation stays as the charge and is marked as an estimate.
3. On abort or failure before output, `ledger.release()` returns the reservation.
4. Concurrent fan-out steps reserve atomically up front, so parallel work cannot collectively overshoot a limit.

Budgets never fail open silently: "no price known and `block` policy" is a rejection, not a pass.

### 6.7 Streaming matrix

| Strategy | `stream: true` via `/v1/chat/completions` | Semantics |
|---|---|---|
| Ordering strategies | Supported | Identical to single-model: headers held until the first meaningful event, fallback before commit, error event after commit |
| `synthesis` | Supported for the synthesizer only | Candidate calls and any retries run before commit; the synthesizer's stream is forwarded. Headers are held until it produces its first meaningful event, so total pre-commit time is bounded by the combo deadline and must stay below proxy idle limits |
| `pipeline` | Supported for the final stage only | Earlier stages run before commit; the final stage streams |
| `rag` | Supported for generation only | Embedding and retrieval run before commit |
| `parallel_compare` | Not available via chat completions | Run endpoint returns one JSON result after all participants finish or the deadline is reached |

Streaming requests that need long pre-commit work should expect a long wait for the first byte. A progress-heartbeat mode (send headers early and emit comments while stages run) is a deliberate **backlog** item because it gives up clean HTTP errors on late failure.

### 6.8 Nested combos and cycles

v1 forbids nesting: targets reference provider, account, and model only. Validation rejects any target whose model resolves to a `combo/` name, and the runtime resolver refuses to resolve a combo from inside a combo (`depth > 0`). Consequently no cycle detection is required in v1. If nesting is ever added, it must come with graph cycle detection at save time, a runtime depth limit (at most 2), a shared budget and deadline, and an ADR.

### 6.9 Retry safety, idempotency, and side effects

- The gateway never executes tools or code, so its own side effects are limited to upstream spend and duplicate tool-call *proposals* returned to the client.
- Existing rules continue: no retry after commit; `x-gateway-no-retry` and `allow_fallback: false` limit a request to one attempt.
- **Requests that include `tools` are rejected (`400 tools_not_supported_by_strategy`) by `parallel_compare` and `synthesis`**, because several independent tool-call proposals cannot be merged safely. `pipeline` accepts tools only for a stage explicitly marked `allow_tools: true` (normally the final stage).
- Each fan-out step is independent; a step whose output has already been consumed by a later stage is never retried.
- There is no idempotency-key mechanism in v1 because providers do not offer one consistently. Duplicate upstream work after ambiguous timeouts remains possible and documented.

### 6.10 Data model changes (expand-only)

| Table | Change |
|---|---|
| `combos` | Add `strategy` (text, default `fallback`), `strategy_config` (jsonb), `budget` (jsonb), `schema_version` (int). Existing rows backfilled to `strategy = 'fallback'` with their current `policy` unchanged |
| `combo_candidates` | Add `group` (text, default `main`) and `weight` (int, nullable). New unique index `(combo_id, group, position)`; the old `(combo_id, position)` index is dropped in a later release (contract step) |
| `models` | Add `price_input_per_mtok`, `price_output_per_mtok`, `price_currency`, `price_source`, `price_updated_at`, `max_output_tokens` (all nullable) |
| `usage_events` | Add `combo_id`, `strategy`, `upstream_calls`, `cost_amount` (nullable), `cost_currency`, `cost_basis` (`actual` / `estimate` / `unknown`), `cost_charge` (nullable; ledger charge) and an index on `(combo_id, ts)` |
| `usage_steps` (new) | `event_id`, `step_index`, `role`, `provider`, `model_id`, `account_id`, `status`, `error_category`, `latency_ms`, `ttft_ms`, `tokens_in`, `tokens_out`, `cost_amount`, `cost_basis`; retention follows `usage_events` |
| Phase 13 only | Collections, documents, chunks, and vector columns (§6.14) |

The usage buffer's cap now counts events plus steps. Raise the cap proportionally (for example 5,000 events and 20,000 steps) and keep drop-oldest with a drop counter.

### 6.11 Admin API additions

- `POST /api/admin/combos/validate` validates a draft (existence, enabled state, capabilities, fan-out and call caps, nesting, pricing, stage graph) and returns errors and warnings without saving.
- `POST /api/admin/combos/:id/plan` is the **explain** endpoint. It takes a sample request description (required capabilities, size, task) and returns the ordered candidates, excluded targets with reasons, matched rule, and worst-case upstream calls and cost bound. It calls no upstream, so it costs nothing.
- `POST /api/admin/combos/:id/test-run` makes real upstream calls. It requires `confirm: true` whenever the worst-case cost bound is unknown or above a configured threshold, and returns per-step status, latency, and usage.
- `GET/PATCH /api/admin/models/:id` extended with pricing fields.
- `GET /api/admin/usage` and `/usage/summary` accept `combo_id` and `strategy` filters and return cost totals with an `unknown_cost_calls` count.
- `GET /gateway/v1/combos` and `POST /gateway/v1/combos/{name}/run` (gateway-key authenticated, key scope applies).

### 6.12 Dashboard additions

- A separate **Virtual models** area, visually distinct from Providers and Models, with badges for *Virtual model*, strategy, and result type (chat completion or run result).
- Combo editor driven by strategy: targets with groups, drag-to-order, and weight inputs; smart-rule editor; pipeline stage editor with role, group, template, output contract, and limits; requirements, limits, and budget panels.
- Live validation panel (errors and warnings from the validate endpoint) and a worst-case calls/cost indicator.
- **Plan preview** (explain) and **Test run** with a cost confirmation dialog and a per-step results table (status, latency, tokens, cost or "unknown").
- Models page: pricing editor distinguishing *unknown* from *free*.
- Usage page: combo filter, step drill-down, cost summaries that always show the unknown-cost count.
- All existing UI rules still apply: four states per page, pagination, no fast polling, no secrets in the browser.

### 6.13 Provider expansion

**Tiers**

| Tier | What | Status |
|---|---|---|
| A. OpenAI-compatible presets | Configuration plus tests; no adapter code | Default path |
| B. Native adapters | Only when no compatible endpoint exists (for example Anthropic Messages or Gemini native), each with an ADR and contract tests | On demand |
| C. Custom endpoints | Blocked until the SSRF defenses in the master plan §6.8 exist | Backlog |

**Onboarding checklist** (all must be recorded in `docs/providers.md` per provider):

1. Terms permit API use through a gateway, and multi-account use if you intend it.
2. Authentication style and fixed base URL.
3. Model list endpoint and model-ID format (including slashes).
4. Streaming format, including whether and where usage is reported.
5. Supported parameters, tools, JSON modes, and vision.
6. Rate-limit semantics: headers, reset behavior, and whether limits are per model or per account (`rateLimitScope`).
7. Error format and mapping to the gateway's error classes.
8. Free-tier quotas and known instability.
9. **Data policy note:** whether prompts may be retained or used for training. Shown in the dashboard so private data is not sent to the wrong provider.

**Conformance harness.** One shared suite runs against any preset using a fake HTTP server with sanitized recorded fixtures (chat, stream, usage chunk, tools, error bodies, a `429` with headers, malformed stream). An env-gated `npm run provider:live-smoke -- <preset>` verifies against the real service manually; it never runs in CI. Results generate the verified-capability matrix in `docs/providers.md` with dates.

**Curation.** Start with a small set you will actually use (roughly 8 to 12 across the wave plan), add through waves of 3 to 5, and re-verify when a provider changes.

### 6.14 Embeddings and RAG constraints (Phase 13)

- RAG needs things the gateway does not have today: a `/v1/embeddings` route, document storage, a vector index, chunking, and retrieval. Treat it as a separate, gated module, not as part of the combo core.
- **Embedding-space integrity.** Every collection is created with one pinned embedding model and dimension. Retrieval always embeds the query with that same model. **Embedding fallback is allowed only between targets that serve the identical model and dimension** (for example the same model through different accounts). Switching models requires a new collection and re-ingestion; mixing spaces is rejected.
- **Vector store:** verify that your Neon plan supports `pgvector` and its storage limits before committing. Each distinct dimension needs its own vector column or table; start with one or two dimensions.
- **Data handling is new:** documents are user content stored by the gateway. They need explicit retention and delete controls, encryption-at-rest posture documented, no logging of content, and size and count caps. This is a different data class from the usage metadata the gateway stores today.
- **Resource limits:** ingestion streams and batches (bounded body, chunk, and batch sizes) so the 512 MB instance is not exhausted.
- The `rag` strategy retrieves, assembles a bounded context (retrieved text is untrusted data), and streams only the final generation.
- Gate: start only if the dogfood log shows a concrete RAG need (rule R-21).

---

## 7. Implementation rules (additions)

These extend R-1 to R-33 from the master plan.

| ID | Rule |
|---|---|
| R-34 | Ordering strategies are pure functions of their inputs plus injected state (`rng`, `clock`, counters, pricing). No I/O. |
| R-35 | Orchestrators never call adapters directly; they use only `AttemptRunner`, which owns timeouts, classification, cooldowns, budget reservation, and per-step usage. |
| R-36 | Everything that fans out is bounded by system-level caps that combos cannot raise; save-time validation uses the worst case. |
| R-37 | Reserve before spend: slots and budget are acquired before work starts and released or reconciled in `finally`. |
| R-38 | Never fabricate cost or token counts. Unknown stays `null`, in storage and in the UI. |
| R-39 | Combos reference provider/account/model targets only, never other combos. |
| R-40 | Existing single-model behavior is protected by golden fixtures; any diff in them needs explicit sign-off in the pull request. |
| R-41 | Candidate outputs, stage outputs, and retrieved text are untrusted data. Templating is substitution only, never evaluation. |
| R-42 | Multi-call strategies are opt-in per combo and always record per-step usage (metadata only). |
| R-43 | New behavior ships behind the `ENABLE_NEW_STRATEGIES` flag, off by default, until its phase exit checklist passes. |
| R-44 | A provider preset is merged only with a passing conformance run and an updated `docs/providers.md` entry. |

---

## 8. Phase-by-phase implementation

Phases continue from the master plan and replace its Phase 7 backlog for these items (recorded in ADR-002). Effort is in days of focused solo work.

| Phase | Name | Effort |
|---|---|---|
| 8 | Inventory, baseline, and seams | 2 |
| 9 | Provider expansion (repeat as waves) | 3–5 per wave |
| 10 | Ordering strategies and smart routing | 5 |
| 11 | Pricing, budgets, and cost tracking | 4 |
| 12 | Orchestrators (parallel, synthesis, pipeline, coding review) | 7–8 |
| 13 | Embeddings and RAG (gated) | 5–7 |
| 14 | Harden and dogfood | 4 + 1–2 weeks of use |

---

### Phase 8 — Inventory, baseline, and seams (2 days)

**Goal:** prove the starting point, protect compatibility, and add only the seams the extension needs, with zero behavior change.

| # | Task | Details |
|---|---|---|
| 8.1 | Architecture inventory | Map this plan to the real code: where are the planner, executor, per-attempt call path, snapshot, usage buffer, preset registry, admin routes, dashboard routes, and contract tests? List what can be reused and what is missing. Record findings in `docs/adr/ADR-002-orchestration-scope.md` |
| 8.2 | ADR-002 | Record that parallel execution, budgets, cost estimation, round-robin, and embeddings move from out-of-scope or backlog to scoped work; list the invariants (§4) and non-goals (§3.3) |
| 8.3 | Compatibility baseline | Run the existing test suite, lint, typecheck, and build and record the real output. Capture golden fixtures for single-model requests and existing combos (streaming and non-streaming, error cases). These become the regression gate |
| 8.4 | Performance baseline | Re-run benchmark profiles A and B from the master plan on the current build and save results for later comparison |
| 8.5 | Feature flag | Add `ENABLE_NEW_STRATEGIES` (default off) and the per-combo `strategy` default `fallback` |
| 8.6 | Expand migration | Apply the additive schema changes in §6.10 (nullable columns, new table, new unique index); backfill existing combos to `fallback` and `group = main`. Test on a copy of realistic data; verify the previous code still runs against the new schema |
| 8.7 | Seams | Only if missing: (a) an `OrderingStrategy` hook in the planner with `priority` as the first implementation, behavior identical; (b) an `AttemptRunner` primitive extracted from the existing per-attempt path; (c) injectable `rng` and clock; (d) in-flight counters per account. Prove no behavior change with the golden fixtures and benchmark profile A/B (single-model overhead unchanged within measurement noise) |
| 8.8 | Config schema | `ComboConfig` Zod discriminated union v1 and the save-time validator module in the shared package |
| 8.9 | Docs | Apply the master-plan amendments (§12) and add placeholders in `docs/api-contract.md` for combo endpoints |

**Exit checklist**

- [ ] Existing test suite, lint, typecheck, and build results recorded from real runs
- [ ] Golden fixtures captured and passing unchanged after the seams are added
- [ ] Benchmark A/B overhead unchanged within noise
- [ ] Migration applied and previous code verified against the new schema
- [ ] ADR-002 written; master-plan amendments applied

---

### Phase 9 — Provider expansion (3–5 days per wave)

**Goal:** add providers safely and verifiably through presets.

| # | Task | Details |
|---|---|---|
| 9.1 | Checklist and matrix | Create `docs/providers.md` with the §6.13 onboarding checklist and the verified-capability matrix template |
| 9.2 | Conformance harness | Shared suite plus sanitized fixtures; `npm run provider:conformance -- <preset>`; env-gated manual `provider:live-smoke` |
| 9.3 | Preset schema extension | `rateLimitScope`, `supports` (parameters, JSON modes, tools, vision), `dataPolicyNote`, default models with capabilities, discovery flag |
| 9.4 | Scope-aware cooldowns | Implement `(account, model)` versus `account` cooldown scope from the preset; auth and connection errors always cool the account |
| 9.5 | Wave 1 presets | Add 3 to 5 providers chosen after the onboarding checklist (terms, data policy, streaming and usage behavior). Each needs a passing conformance run and a matrix entry |
| 9.6 | Native adapter (only if needed) | ADR, adapter, and contract tests in a separate wave |
| 9.7 | Dashboard | Provider cards show verified capabilities, data policy note, and rate-limit scope |

**Tests:** the conformance suite per preset (chat, stream, usage, tools, errors, `429` with headers, malformed stream); cooldown scope behavior; golden fixtures unchanged.

**Exit checklist**

- [ ] Every new preset passes conformance and has a dated matrix entry
- [ ] OpenAI-compatible presets required no adapter interface changes
- [ ] Data policy notes visible in the dashboard
- [ ] Golden fixtures and existing tests unchanged and passing

---

### Phase 10 — Ordering strategies and smart routing (5 days)

**Goal:** add every Tier 1 strategy as a pure ordering function that rides on the existing fallback executor.

| # | Task | Details |
|---|---|---|
| 10.1 | `round_robin` | Per-combo cursor over eligible targets; advances once per request; correct behavior when targets enter or leave cooldown |
| 10.2 | `weighted` | Smooth weighted round-robin; integer weights 1 to 1000; deterministic sequence under a fixed eligibility set |
| 10.3 | `least_in_flight`, `p2c` | Use in-flight counters; injectable RNG; deterministic ties |
| 10.4 | `last_known_good` | Last successful target first while eligible; TTL decay; per combo |
| 10.5 | Context estimate utility | Body bytes to estimated input tokens with configurable `chars_per_token`; always labeled an estimate |
| 10.6 | `context_optimized` and context-aware fallback | Best-fit ordering by `context_limit`; on `context_length_exceeded`, continue only to targets with a known larger `context_limit` (opt-in per combo); otherwise return `400 context_length_exceeded` |
| 10.7 | `cost_optimized` | Ascending known expected cost; unknown prices last or excluded per policy (pricing entry arrives in 10.9) |
| 10.8 | `smart` rules engine | First-match rules, `x-gateway-task` header with allowed-task validation, groups, defaults, reasoned failures |
| 10.9 | Pricing editor (minimal) | Admin API and UI for model pricing fields, distinguishing unknown from free |
| 10.10 | Validation and explain | Save-time validator rules for each strategy; `validate` and `plan` (explain) endpoints |
| 10.11 | Dashboard | Virtual models area, strategy selector for Tier 1, weights, groups, rules editor, explain panel |
| 10.12 | Docs | Update `docs/api-contract.md`: combo semantics, `x-gateway-task`, new headers, new error codes |

**Tests (deterministic):** each strategy's ordering with a seeded RNG and a fake clock; weighted sequence matches the expected cycle and converges to the weights over many requests; cooldown and eligibility changes mid-rotation; rules matching and non-matching; unknown task header rejected; context estimate boundaries; context-aware fallback only to larger known limits; golden fixtures unchanged for `priority` and direct models.

**Exit checklist**

- [ ] Every Tier 1 strategy passes deterministic tests and works through `/v1/chat/completions`, streaming and non-streaming
- [ ] Ordering strategies inherit fallback, cooldown, and deadline behavior without duplicate logic
- [ ] Explain endpoint reproduces the ordering the executor actually uses
- [ ] Golden fixtures and benchmark profile A/B unchanged for single-model requests

---

### Phase 11 — Pricing, budgets, and cost tracking (4 days)

**Goal:** enforce budgets before spending, without fabricating numbers.

| # | Task | Details |
|---|---|---|
| 11.1 | Cost calculator | Actual, upper-bound estimate, and unknown, per §6.5 |
| 11.2 | `BudgetLedger` | In-memory reserve, commit, and release; atomic reservation for fan-outs; per-request and windowed scopes; token budgets |
| 11.3 | Boot hydration | One SQL aggregate over persisted usage to initialize windows; documented as approximate |
| 11.4 | Enforcement points | Before each attempt and each fan-out; `request_exceeds_budget`, `budget_exceeded`, and `unknown_price_blocked` errors; `on_unknown_price` policy |
| 11.5 | Rate-limit units | Charge planned upstream calls to the per-key bucket |
| 11.6 | Usage persistence | Extend `usage_events`, add `usage_steps`, raise buffer caps, keep drop-oldest and the drop counter |
| 11.7 | Dashboard | Usage and cost summaries by combo and strategy, step drill-down, an always-visible unknown-cost count, budget status per combo |
| 11.8 | Docs | Budget semantics and approximation notes |

**Tests:** per-request limit blocks before spend; windowed limit blocks and returns `Retry-After`; unknown price under `block` is rejected and under `allow_and_flag` is flagged and excluded from currency totals; concurrent reservations never overshoot (race test); release on abort; hydration after restart; token budgets without pricing; no code path writes an invented cost.

**Exit checklist**

- [ ] Budgets are enforced before additional work starts wherever prices are known
- [ ] Unknown costs remain unknown in storage, API, and UI
- [ ] A restart does not zero a windowed budget (hydration verified), and the approximation is documented
- [ ] Per-key rate limiting reflects planned upstream calls

---

### Phase 12 — Orchestrators (7–8 days)

**Goal:** add bounded multi-call strategies without changing single-model behavior.

| # | Task | Details |
|---|---|---|
| 12.1 | Orchestrator framework | `RunContext`, deadline and abort tree, all-or-nothing slot-group acquisition, combo semaphore, per-step usage via `AttemptRunner`, caps from §6.4 |
| 12.2 | `parallel_compare` and run endpoint | Fan-out with `wait: all` or `quorum(n)`, cancel stragglers after quorum, partial-failure statuses, `gateway.combo.run` schema; `GET /gateway/v1/combos` |
| 12.3 | `synthesis` | Candidates, anonymized randomized labels, truncation with marker, template versioning, `min_successes`, `on_synthesis_failure`; untrusted-input handling; no confidence fields |
| 12.4 | `pipeline` | Stage contracts, substitution-only templating, JSON output validation with one repair retry, `on_failure` modes, bounded revision loop, `allow_tools` per stage |
| 12.5 | `coding_review` preset | A pipeline template with a distinct-provider reviewer and a JSON verdict |
| 12.6 | Streaming per §6.7 | Final-stage or synthesizer streaming; `combo_requires_run_endpoint` for parallel on chat completions; held headers until commit |
| 12.7 | Validation | Worst-case call cap, fan-out cap, nesting rejection, stage graph and `skip` dependency checks, tools policy, distinct-provider constraints |
| 12.8 | Dashboard | Pipeline stage editor, participant and synthesizer selection, test run with cost confirmation, per-step results (status, latency, tokens, cost or unknown) |
| 12.9 | Docs | Run endpoint schema, streaming matrix, limits, and limitations (including that review is advisory) |

**Tests (mocked adapters and the fake upstream):** parallel with all succeeding, partial failure, all failing, quorum with straggler cancellation, deadline expiry returning partial results; synthesis with one or more candidate failures below and above `min_successes`, synthesis step failure under each policy, oversized candidates truncated; pipeline stage failure under each `on_failure` mode, invalid JSON output with and without repair, revision loop bound, template injection attempts treated as data; client disconnect aborting every in-flight step and releasing slots and reservations; slot-group all-or-nothing under contention; tools rejected where required; nested combo and over-cap combos rejected at save and at runtime; golden fixtures unchanged.

**Exit checklist**

- [ ] Each orchestrator meets its streaming semantics from §6.7
- [ ] Fan-out, stage, call, deadline, and concurrency caps are enforced and tested, including under contention
- [ ] Cancellation propagates to all steps; no leaked slots, reservations, or timers
- [ ] Per-step usage recorded without prompts or responses
- [ ] Single-model golden fixtures and benchmark A/B unchanged

---

### Phase 13 — Embeddings and RAG (gated; 5–7 days)

**Start only if the dogfood log shows a concrete need (R-21).**

| # | Task | Details |
|---|---|---|
| 13.1 | Embeddings route | `POST /v1/embeddings` through presets that support it; contract entry, validation, and error mapping; embedding fallback only across identical model and dimension |
| 13.2 | Embedding-space pinning | Collection metadata records model and dimension; mismatches rejected; changing models requires a new collection |
| 13.3 | Vector store | Verify `pgvector` availability and limits on your Neon plan; additive migration for collections, documents, chunks, and vectors |
| 13.4 | Ingestion | Bounded body, chunk, and batch sizes; streaming processing; delete and retention controls; no content logging |
| 13.5 | Retrieval | Top-k with a fixed distance metric; bounded context assembly; retrieved text treated as untrusted |
| 13.6 | `rag` strategy | Embed query, retrieve, assemble context, generate; only generation streams; per-step usage and budgets apply to embedding and generation |
| 13.7 | Dashboard | Minimal collections page: create, ingest, delete, pinned model shown |
| 13.8 | Docs | Data handling, retention, space-pinning rules, and limits |

**Tests:** mismatched embedding space rejected; embedding fallback across identical model and dimension only; ingestion limits; deletion removes vectors; retrieval correctness on a small fixture corpus; RAG streaming; budgets include embedding cost; no content in logs.

**Exit checklist**

- [ ] Embedding space is pinned per collection and mismatches are rejected
- [ ] Document retention and deletion work and are documented
- [ ] Ingestion respects memory and size limits on the target instance

---

### Phase 14 — Harden and dogfood (4 days + 1–2 weeks of use)

| # | Task | Details |
|---|---|---|
| 14.1 | Benchmarks | Re-run profiles A to E; confirm single-model overhead is unchanged. Add profiles for the new paths: F (3-way parallel), G (synthesis), H (3-stage pipeline), I (weighted load balancing across 4 accounts). Record hardware, runtime, and commit as in master plan §6.15 |
| 14.2 | Drills | Provider rate-limit storms under load balancing; budget exhaustion mid-traffic; restart with hydration; client disconnect during parallel and pipeline runs; Neon outage while warm |
| 14.3 | Security review | Template injection and untrusted-input handling; cost-amplification abuse by a leaked key (rate-limit units, caps, budgets); revocation aborts in-flight multi-call runs; no new SSRF surface; log review for leakage |
| 14.4 | Documentation | Runbook updates (budgets, hydration, flag rollback), provider matrix, API contract, combo cookbook |
| 14.5 | Dogfood protocol | Use daily for 1 to 2 weeks, logging real failures and annoyances with request IDs |
| 14.6 | Backlog | Rank deferred items (session stickiness, progress heartbeats, nested combos, reset-aware routing, further providers) from evidence |
| 14.7 | Release | Turn on `ENABLE_NEW_STRATEGIES` in production after the checklist; tag `v1.1.0` |

**Exit checklist**

- [ ] Benchmarks recorded; single-model targets still met; new-path numbers documented
- [ ] Drills passed; flag rollback verified
- [ ] Security review complete; no secrets or content in logs
- [ ] Backlog ranked from real use

---

## 9. Testing strategy and traceability to the original test list

**Tooling for determinism:** mocked adapters, the existing `fake-upstream` (extended with per-model scripts: delay, status, usage, malformed output), an injectable seeded `rng`, and an injectable fake clock.

| Original test requirement | Where it is covered |
|---|---|
| Primary success and fallback | Phase 10 tests for each ordering strategy; golden fixtures for `priority` |
| Retryable and non-retryable errors | Existing classification table plus context-aware fallback tests (Phase 10) |
| Parallel partial failures | Phase 12 parallel and synthesis tests |
| Cancellation and timeout handling | Phase 12 abort-tree tests; deadline and per-step timeout tests |
| Capability mismatch | Validator tests at save time and request time (all phases) |
| Cost-limit enforcement | Phase 11 ledger, race, and policy tests |
| Weighted and round-robin selection | Phase 10 deterministic sequence and convergence tests |
| Pipeline stage failures | Phase 12 `on_failure`, invalid-output, and revision-bound tests |
| Combo cycles and recursion limits | Phase 12 nesting-rejection tests (save time and runtime) |
| Streaming compatibility | Streaming matrix tests per strategy; official SDK and UI-client re-run (Phase 10 and 12) |
| Single-provider regression | Golden fixtures and benchmark A/B in Phases 8, 9, 10, 12, and 14 |

**Added tests not in the original list:** budget reservation races; abort propagation and slot release during fan-out; slot-group contention (no deadlock); template and prompt-injection handling as data; migration backfill and previous-code compatibility; restart hydration of windowed budgets; per-key rate-limit units; provider conformance per preset; feature-flag off behaves exactly like the old build; embedding-space mismatch.

**Reporting:** each phase's verification records the real output of the project's test suite, lint, typecheck, and build, plus the benchmark results where required.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| Scope creep toward OmniRoute parity | Tiers, non-goals, strategy catalog decisions, evidence gate |
| Regression of the working single-model path | Golden fixtures, feature flag, benchmark A/B, expand-only migrations |
| Cost amplification (fan-out multiplies upstream usage) | Rate-limit units, all-or-nothing slots, caps, budgets, reservation ledger |
| Budgets inaccurate across restarts or buffer drops | Boot hydration, approximation documented, per-request budgets exact |
| Unknown prices make budgets unenforceable | `on_unknown_price` policy defaulting to `block`; token budgets as a price-independent control |
| Prompt injection through candidate or stage outputs | Treat as data, anonymized delimited inputs, substitution-only templates, no tool execution, advisory framing |
| Long pre-commit waits for streaming synthesis or pipelines | Deadline caps, documented first-byte latency, heartbeat mode deferred with rationale |
| Provider terms, data retention, and training use | Onboarding checklist, data policy note in the dashboard, no OAuth or stealth providers |
| Provider drift breaking presets | Conformance harness, dated matrix, periodic live smoke |
| In-memory state lost on restart | Documented; hydration for budgets; cursors and counters reset harmlessly |
| Embedding-space mixing silently corrupts retrieval | Per-collection pinning and mismatch rejection |
| RAG data handling expands the data class | Gated phase, retention and deletion controls, no content logging |
| Single-instance limit meets more complex state | Still unsupported for multiple instances; shared state required first |

---

## 11. Definition of done and reporting rule

The extension is done when:

- Every Tier 1 strategy, budgets and cost tracking, and the Tier 3 orchestrators work as specified, each behind the flag until its phase exit checklist passes.
- Single-model requests and existing combos behave identically (golden fixtures pass unchanged) and single-model benchmark targets still hold.
- New providers each have a passing conformance run and a dated matrix entry.
- Fan-out, stage, call, deadline, concurrency, and budget limits are enforced and tested, including under contention and cancellation.
- No fabricated cost or token values exist anywhere; unknown is represented as unknown.
- Documentation (API contract, providers matrix, runbook, master plan) reflects what is actually implemented, with remaining limitations listed.
- **Completion is reported only from real command output** (test suite, lint, typecheck, build, benchmarks) recorded in the repository. Anything not run or not passing is reported as such.

---

## 12. Required amendments to the master plan

| Section | Change |
|---|---|
| §2.2 Post-MVP | Remove round-robin/health-aware routing and embeddings from the backlog; point to Phases 10 and 13 |
| §2.3 Out of scope | Replace "budgets/quotas", "cost estimation", and "parallel multi-model execution" with their bounded versions (Phases 11 and 12); keep subscription/OAuth providers, stealth or region proxies, auto-scoring, and nested combos out |
| §3 Functional requirements | Add FR-12 combos and strategies, FR-13 budgets and cost, FR-14 provider expansion and conformance |
| §4 Non-functional | Add: single-model overhead unchanged; caps on fan-out, stages, and upstream calls; per-key limits count upstream calls |
| §6.3 Request lifecycle | Add the virtual-model resolver and the ordering-versus-orchestrator dispatch |
| §6.7 Fallback rules | `context_length_exceeded` may fall back to a known larger-context target when the combo opts in |
| §6.11 Data model | Apply §6.10 of this document |
| §6.12 API surface | Add the combo validate, plan, test-run, run, and discovery endpoints |
| §6.14 API contract | Document `combo/` semantics, `x-gateway-task`, the new headers, the run endpoint, and `/v1/embeddings` once Phase 13 ships |
| §7 Rules | Add R-34 to R-44 |
| §8 Phase 7 | Replace the matching backlog rows with a pointer to ADR-002 and Phases 8 to 14 |
| §10 Risks | Add the extension risks |
| Appendix A | Add the new error codes from §13 |

---

## 13. Appendix

### A. Combo configuration examples

**Weighted load balancing with fallback (single result)**

```json
{
  "name": "balanced-chat",
  "enabled": true,
  "strategy": "weighted",
  "schema_version": 1,
  "targets": [
    { "provider": "providerA", "account_id": null, "model_id": "model-x", "group": "main", "position": 1, "weight": 3 },
    { "provider": "providerB", "account_id": null, "model_id": "model-y", "group": "main", "position": 2, "weight": 1 }
  ],
  "requirements": { "capabilities": ["chat", "stream"], "allow_unknown_capabilities": false },
  "limits": { "deadline_ms": 60000, "max_attempts": 3, "attempt_timeout_ms": 45000, "ttft_timeout_ms": 15000, "allow_fallback": true },
  "budget": { "max_tokens_per_request": 20000, "on_unknown_price": "block" },
  "strategy_config": {}
}
```

**Parallel comparison (run endpoint only)**

```json
{
  "name": "compare-three",
  "strategy": "parallel_compare",
  "targets": [
    { "provider": "providerA", "model_id": "model-x", "group": "main", "position": 1 },
    { "provider": "providerB", "model_id": "model-y", "group": "main", "position": 2 },
    { "provider": "providerC", "model_id": "model-z", "group": "main", "position": 3 }
  ],
  "limits": { "deadline_ms": 60000, "attempt_timeout_ms": 45000, "max_concurrency": 3 },
  "strategy_config": { "wait": "all", "quorum": null }
}
```

**Synthesis**

```json
{
  "name": "synth-answer",
  "strategy": "synthesis",
  "strategy_config": {
    "participants_group": "candidates",
    "synthesizer_group": "synthesizer",
    "min_successes": 2,
    "max_candidate_chars": 6000,
    "template_version": 1,
    "on_synthesis_failure": "fail"
  }
}
```

### B. Run endpoint request and response

`POST /gateway/v1/combos/compare-three/run` (Bearer gateway key; key scope must include the combo)

Request: the same `messages` and parameter fields as chat completions, plus optional `options: { "wait": "all" }`.

Response (`gateway.combo.run`):

```json
{
  "id": "run_01...",
  "object": "gateway.combo.run",
  "combo": "compare-three",
  "strategy": "parallel_compare",
  "status": "partial",
  "results": [
    {
      "target": { "provider": "providerA", "model": "model-x" },
      "status": "ok",
      "latency_ms": 1840,
      "ttft_ms": null,
      "finish_reason": "stop",
      "message": { "role": "assistant", "content": "..." },
      "usage": { "prompt_tokens": 412, "completion_tokens": 233, "total_tokens": 645 },
      "cost": { "amount": 0.0012, "currency": "USD", "basis": "actual" }
    },
    {
      "target": { "provider": "providerB", "model": "model-y" },
      "status": "ok",
      "latency_ms": 2210,
      "message": { "role": "assistant", "content": "..." },
      "usage": { "prompt_tokens": null, "completion_tokens": null, "total_tokens": null },
      "cost": { "amount": null, "currency": null, "basis": "unknown" }
    },
    {
      "target": { "provider": "providerC", "model": "model-z" },
      "status": "error",
      "latency_ms": 10003,
      "error": { "code": "upstream_timeout", "message": "No response within the attempt timeout" }
    }
  ],
  "totals": { "upstream_calls": 3, "cost": { "amount": 0.0012, "currency": "USD", "unknown_cost_calls": 2 } },
  "request_id": "req_..."
}
```

Run `status` is `complete` (all targets succeeded), `partial` (some succeeded), or `failed` (none succeeded; HTTP `502`). There is no field implying correctness, agreement, or confidence.

### C. Pricing record example

```json
{ "provider": "providerA", "model_id": "model-x",
  "price_input_per_mtok": 0.15, "price_output_per_mtok": 0.60, "price_currency": "USD",
  "price_source": "manual (provider pricing page)", "price_updated_at": "2026-10-01",
  "max_output_tokens": 8192 }
```

`price_input_per_mtok: 0` means known free; `null` means unknown.

### D. New error codes

| Code | HTTP | Meaning |
|---|---|---|
| `combo_requires_run_endpoint` | 400 | The combo returns multiple results; use `/gateway/v1/combos/{name}/run` |
| `tools_not_supported_by_strategy` | 400 | The strategy cannot accept `tools` |
| `request_exceeds_budget` | 400 | Pre-flight upper bound exceeds the per-request budget |
| `unknown_price_blocked` | 400 | A budget is set, a price is unknown, and `on_unknown_price` is `block` |
| `budget_exceeded` | 429 | Windowed budget exhausted; includes `Retry-After` at window reset |
| `invalid_stage_output` | 502 | A pipeline stage returned output that failed its contract after any allowed repair |
| `pipeline_stage_failed` | 502 | A stage failed under `on_failure: fail`; names the stage ID |
| `insufficient_successes` | 502 | Fewer than `min_successes` candidates succeeded for synthesis |
| `embedding_space_mismatch` | 400 | Phase 13: the embedding model or dimension does not match the collection |

Save-time validation errors (nested combo, fan-out or call cap exceeded, missing target, missing capability, invalid stage graph) are returned by the admin API as `400 invalid_combo` with a list of field-level problems.
