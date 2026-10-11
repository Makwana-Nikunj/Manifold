# Personal AI Gateway — Master Plan

Single consolidated document: scope, functional and non-functional requirements, technology, architecture (including the API contract, environment/secret separation, and benchmark specification), implementation rules, deployment steps, and detailed phase-by-phase implementation.

**Contents**

1. Overview
2. Scope
3. Functional requirements
4. Non-functional requirements
5. Technology stack
6. Architecture (incl. §6.14 API contract, §6.15 benchmark spec, §6.16 environments and secrets)
7. Implementation rules
8. Phase-by-phase implementation
9. Deployment and operations
10. Risks
11. MVP definition of done
12. Requirements-to-phase traceability
13. Appendix: error codes and repository layout

---

## 1. Overview

A small, remotely accessible gateway that exposes **one OpenAI-compatible, authenticated API** in front of several AI providers, plus a lightweight admin dashboard for provider accounts, models, combos (named fallback chains), gateway keys, and usage.

**Design principles**

1. **Boring and small.** One process, one database, one deployable service.
2. **The request path never waits on the database.** Config lives in memory; writes are buffered.
3. **Bounded everything.** Concurrency, retries, queues, buffers, pools, deadlines.
4. **Fail loudly and explicitly.** Reject unsupported features; never silently drop, substitute, or default.
5. **Ship, then dogfood, then add.** No advanced feature without a real problem observed in use.
6. **Secrets stay server-side.** Provider credentials never reach the browser, logs, or exports.

**Acceptance clients (use at least two):** the official OpenAI SDK (Node or Python), Open WebUI, Cursor/Continue, `curl`. "Compatible" means these work.

**Primary user:** one administrator who is also the main API consumer.

---

## 2. Scope

### 2.1 MVP (in scope)

- Single admin user, password login, secure session cookie.
- Provider account CRUD from a **predefined provider list**; multiple accounts per provider; encrypted credentials; test-connection.
- Model catalog with manual entry and optional discovery; tri-state capability flags.
- Gateway API keys: create, label, scope, revoke, rotate; hashed at rest; immediate revocation.
- `GET /v1/models` and `POST /v1/chat/completions` (streaming and non-streaming) with cancellation propagation.
- Unambiguous model-name resolution (`combo/<name>`, `provider/model`, unique bare IDs).
- Combos: ordered fallback chain, required capabilities, per-combo deadline and retry policy.
- Reliability: layered timeouts, bounded retries with jitter, `Retry-After` handling, per-account cooldown, first-token timeout.
- Usage metadata (no prompts or completions): bounded buffer, batched inserts, paginated table, SQL summaries, retention cleanup.
- Dashboard: Overview, Providers, Models, Combos, Keys, Usage, Settings.
- Versioned migrations, tested backup/restore, encryption-key recovery procedure, CI, runbook.

### 2.2 Post-MVP (evidence-gated backlog)

Daily rollups and charts, custom provider endpoints (after SSRF defenses), embeddings, tool-call normalization for non-OpenAI providers, vision, round-robin and health-aware strategies, native Anthropic/Gemini adapters, Responses/Messages API compatibility, TOTP for admin, export/import UI, Prometheus metrics, multi-instance support, full circuit-breaker algorithms.

### 2.3 Out of scope

Multi-tenant SaaS, public registration, billing and subscriptions, budgets/quotas, cost estimation, hosting model weights or GPU inference, guaranteed uptime on free hosting, prompt/response retention by default, arbitrary provider-specific APIs without a defined need, parallel multi-model execution, agent workflows, plugin marketplace.

### 2.4 Responsible-use note

Rotating several free accounts per provider to get around rate limits may violate some providers' terms and can get accounts suspended. Decide multi-account use per provider after reading its terms.

---

## 3. Functional requirements

Each requirement is testable. "Phase" shows where it is delivered (see §8 and §12).

### FR-1 Authentication and access

| ID | Requirement | Phase |
|---|---|---|
| FR-1.1 | Admin APIs require an authenticated session; no admin route exists before authentication is implemented | 5 |
| FR-1.2 | Admin login uses an Argon2id password hash, rate limiting, and progressive lockout | 5 |
| FR-1.3 | Session cookie is `HttpOnly; Secure; SameSite=Strict`, expires in 7 days, and state-changing admin routes check the `Origin` header | 5 |
| FR-1.4 | Inference endpoints require `Authorization: Bearer gw_<env>_<id>_<secret>`; the `<env>` marker (`dev` or `prod`) must match the running environment | 2–3 |
| FR-1.5 | Only the SHA-256 hash of the key secret is stored; the raw key is shown once at creation | 2 |
| FR-1.6 | Keys can be revoked and rotated; revocation takes effect immediately in the running process (new requests are rejected and in-flight requests for that key are aborted) and persists after restart | 2 |
| FR-1.7 | A key can optionally be scoped to a set of combos/models | 4 |
| FR-1.8 | Admin and inference routes are separate surfaces; CORS is not treated as authentication | 3, 5 |
| FR-1.9 | Rotation supports a grace period: the old key gets an `expires_at` and keeps working until then unless revoked; expired keys are rejected with `key_expired` | 2 |
| FR-1.10 | Immediate revocation is guaranteed for a single running instance only; multi-instance use requires shared invalidation first (documented) | 2, 9 |

### FR-2 Provider accounts

| ID | Requirement | Phase |
|---|---|---|
| FR-2.1 | Accounts are created from a predefined provider preset; users cannot enter arbitrary base URLs in the MVP | 3, 5 |
| FR-2.2 | Multiple accounts per provider are supported, each with a label and a priority | 2, 5 |
| FR-2.3 | Credentials are encrypted with AES-256-GCM (unique nonce, AAD binding, key version) | 2 |
| FR-2.4 | Saved credentials are never returned to the frontend, logged, or exported | 2, 5 |
| FR-2.5 | Accounts can be edited, enabled, disabled, tested, and deleted | 5 |
| FR-2.6 | Account status is tracked: unknown, healthy, rate_limited, auth_failed, unavailable, disabled | 4 |
| FR-2.7 | Quota or reset metadata is stored only when the provider exposes it reliably | 7 |

### FR-3 Model catalog

| ID | Requirement | Phase |
|---|---|---|
| FR-3.1 | Models store provider, model ID, display name, context limit, enabled flag, and source (manual/discovered) | 4 |
| FR-3.2 | Capabilities (`chat`, `stream`, `tools`, `vision`) are tri-state: `true`, `false`, or `null` (unknown) | 4 |
| FR-3.3 | Models can be added manually when discovery is unavailable | 4, 5 |
| FR-3.4 | Discovery refresh runs on demand only and is bounded in time and size | 5 |
| FR-3.5 | The system does not promise that model IDs or free tiers stay available | docs |

### FR-4 Inference API

| ID | Requirement | Phase |
|---|---|---|
| FR-4.1 | `GET /v1/models` lists canonical model names (`combo/…`, `provider/model`) visible to the caller's key | 3–4 |
| FR-4.2 | `POST /v1/chat/completions` accepts OpenAI-format requests and returns OpenAI-format responses | 3 |
| FR-4.3 | Streaming uses SSE; the response is committed only at the first meaningful event | 3 |
| FR-4.4 | Client disconnect aborts the upstream request and releases resources | 3 |
| FR-4.5 | Errors use the OpenAI-compatible shape with a stable `code` and a `request_id` | 3 |
| FR-4.6 | Unsupported capabilities or fields are rejected with a clear `400`, never silently dropped | 3–4 |
| FR-4.7 | Tool-call requests pass through only to providers whose `tools` capability is true (or unknown if the combo allows) | 4 |
| FR-4.8 | Every response carries an `x-request-id` header | 3 |
| FR-4.9 | The client's `Authorization` header is never forwarded upstream; provider credentials are never accepted on inference requests | 3 |
| FR-4.10 | The API contract (`docs/api-contract.md`, summarized in §6.14) lists every forwarded, ignored-and-reported, and rejected field, and each has a contract test | 3 |
| FR-4.11 | Responses expose which backend served the request via `x-gateway-provider`, `x-gateway-model`, and `x-gateway-attempts` headers; the response `model` field is the canonical served name | 3 |
| FR-4.12 | Unimplemented endpoints return `404 unsupported_endpoint` rather than behaving unpredictably | 3 |
| FR-4.13 | Compatibility is verified with the official OpenAI SDK (Node and Python) and one real UI client against the deployed gateway | 3, 6 |

### FR-5 Model-name resolution

| ID | Requirement | Phase |
|---|---|---|
| FR-5.1 | `combo/<name>` resolves to a combo; the `combo` prefix is reserved | 4 |
| FR-5.2 | `<provider>/<model>` splits on the first slash only, so model IDs containing slashes resolve correctly | 4 |
| FR-5.3 | A bare model ID is accepted only if exactly one enabled model matches; otherwise `400 ambiguous_model` lists canonical names | 4 |
| FR-5.4 | An unknown name returns `404 model_not_found` | 3 |

### FR-6 Combos and routing

| ID | Requirement | Phase |
|---|---|---|
| FR-6.1 | A combo has an ordered candidate list, required capabilities, a deadline, a max-attempt count, a first-token timeout, and `allow_fallback` | 4 |
| FR-6.2 | The planner is a pure function: `plan(request, snapshot, health) → ordered candidates` | 4 |
| FR-6.3 | Disabled accounts, accounts in cooldown, and candidates failing capability checks are excluded | 4 |
| FR-6.4 | An account is never tried twice for one request | 4 |
| FR-6.5 | Fallback occurs only for eligible failures (see §6.6) and only before commit | 4 |
| FR-6.6 | If all candidates fail, return a normalized error with an attempt summary and no secrets | 4 |
| FR-6.7 | Explicit `provider/model` selection is preserved; no combo substitution happens silently | 4 |
| FR-6.8 | `x-gateway-no-retry: 1` or `allow_fallback: false` limits the request to one attempt | 4 |

### FR-7 Reliability behavior

| ID | Requirement | Phase |
|---|---|---|
| FR-7.1 | Layered timeouts apply: connect/headers, first meaningful event, per-attempt, global deadline, mid-stream idle, max stream duration | 3–4 |
| FR-7.2 | Retries are bounded, use exponential backoff with jitter, and honor `Retry-After` | 4 |
| FR-7.3 | Accounts get cooldowns after rate limits or repeated failures | 4 |
| FR-7.4 | Concurrent upstream calls are capped; excess requests fail fast with `429` and `Retry-After` | 3 |
| FR-7.5 | A failed usage write never changes the response to the client | 5 |
| FR-7.6 | After commit, no provider switching; failures end the stream with an SSE error event and `[DONE]` | 3 |
| FR-7.7 | Fallback may duplicate upstream work; this is documented and the system claims no exactly-once behavior | 4 |
| FR-7.8 | No attempt, wait, or retry may exceed the remaining global deadline; no attempt starts when less than the minimum attempt budget remains | 4 |

### FR-8 Usage and observability

| ID | Requirement | Phase |
|---|---|---|
| FR-8.1 | Each request records ID, timestamp, key ID, requested and selected provider/model, status, error category, latency, time-to-first-token, token counts when returned, attempts, fallback count | 5 |
| FR-8.2 | Prompts and completions are not stored or logged by default | 3 |
| FR-8.3 | Credentials, Authorization headers, cookies, and sensitive upstream error fields are redacted everywhere | 1–6 |
| FR-8.4 | The usage table supports filters and keyset pagination | 5 |
| FR-8.5 | Retention cleanup deletes old rows in small batches on a daily schedule | 5 |
| FR-8.6 | Structured logs carry the request ID and the attempt trail | 1, 3 |

### FR-9 Dashboard

| ID | Requirement | Phase |
|---|---|---|
| FR-9.1 | Pages: Overview, Providers, Models, Combos, Keys, Usage, Settings | 5 |
| FR-9.2 | Every page has loading, empty, success, and error states | 5 |
| FR-9.3 | Lists are paginated; no full-page polling; refetch on focus and after mutations | 5 |
| FR-9.4 | A banner shows when the configuration snapshot is stale or the database is unreachable | 5 |
| FR-9.5 | The combo editor reorders candidates atomically and shows capability warnings | 5 |
| FR-9.6 | The UI never displays saved credentials | 5 |

### FR-10 Configuration and persistence

| ID | Requirement | Phase |
|---|---|---|
| FR-10.1 | All configuration persists in Neon PostgreSQL | 2 |
| FR-10.2 | Related updates run in a transaction that also bumps `config_version` | 2 |
| FR-10.3 | The service never starts with empty or default configuration | 2 |
| FR-10.4 | A refresh failure keeps the last-known-good snapshot and flags it as stale | 2 |
| FR-10.5 | Migrations are versioned, forward-only, and run as a separate controlled step, never at app startup | 1–2 |
| FR-10.6 | Non-secret configuration can be exported separately from credentials | 7 |
| FR-10.7 | An environment guard refuses to start if `APP_ENV` does not match the environment recorded in the database, and rejects gateway keys whose `<env>` marker does not match | 2 |
| FR-10.8 | A reachable but not-yet-bootstrapped database leaves the service not-ready (`bootstrap_required`), never running on defaults | 2 |

### FR-11 Operations

| ID | Requirement | Phase |
|---|---|---|
| FR-11.1 | `GET /health/live` reports process liveness only | 1 |
| FR-11.2 | `GET /health/ready` reports snapshot loaded and recent database success, without querying the database per probe | 1–2 |
| FR-11.3 | Graceful shutdown stops accepting requests, drains in-flight work within a deadline, flushes usage, and closes the pool | 1, 5 |
| FR-11.4 | Backup restore into a separate database is tested | 2, 6 |
| FR-11.5 | Encryption-key rotation and loss-recovery procedures are documented and tested | 2, 6 |
| FR-11.6 | A smoke-test script verifies a deployed environment: health, model list, non-streaming and streaming completion | 3, 6 |
| FR-11.7 | Deployment, rollback, and rotation procedures (§9) are documented and rehearsed | 6 |

---

## 4. Non-functional requirements

| ID | Category | Requirement | Verified in |
|---|---|---|---|
| NFR-P1 | Performance | Gateway overhead, excluding upstream: p95 under 20 ms non-streaming. A measured target defined by §6.15 (paired runs, fixed payloads, stated hardware), not an assumption | Phase 6 benchmarks |
| NFR-P2 | Performance | Steady-state RSS under 256 MB during the 20-stream, 10-minute soak profile on the intended Render plan, with no monotonic growth; measured per §6.15 | Phase 6 benchmarks |
| NFR-P3 | Performance | No database I/O on the inference hot path | Phase 3 code review and test |
| NFR-P4 | Performance | Streams are piped, never fully buffered; the pre-commit buffer is capped at 8 non-meaningful `data:` events / 16 KB, and overflow fails the attempt before commit (§6.6). Also under 30 ms added to time-to-first-token, p95, measured per §6.15 | Phase 3, 6 |
| NFR-P5 | Performance | Dashboard first meaningful paint under 2 s on broadband; all lists paginated | Phase 5–6 |
| NFR-R1 | Resilience | Upstream errors, timeouts, and malformed data never crash the process | Phase 3 tests |
| NFR-R2 | Resilience | Max 32 concurrent upstream calls (configurable); no unbounded queue | Phase 3 |
| NFR-R3 | Resilience | DB pool max 5 connections with a 5 s acquire timeout | Phase 2 |
| NFR-R4 | Resilience | Usage buffer capped at about 5,000 rows with drop-oldest and a drop counter | Phase 5 |
| NFR-R5 | Resilience | A warm instance keeps serving through a Neon outage; a cold start during an outage stays not-ready and self-recovers | Phase 2, 6 |
| NFR-R6 | Resilience | Graceful shutdown drains for up to 25 s | Phase 6 |
| NFR-S1 | Security | HTTPS only in deployment; secure cookie flags; strict security headers and CSP on the dashboard | Phase 1, 5 |
| NFR-S2 | Security | AES-256-GCM with AAD and a versioned keyring; the key is stored apart from the database and backed up offline | Phase 2 |
| NFR-S3 | Security | All input validated with Zod at the boundary; all SQL parameterized | Every phase |
| NFR-S4 | Security | Request-size limit (default 1 MB), `max_tokens` cap (requests above it are rejected, not silently clamped), message-count cap, per-key and admin rate limits | Phase 3, 5 |
| NFR-S5 | Security | Outbound calls use HTTPS, no redirects, and a response-size cap; client Authorization is never forwarded | Phase 3 |
| NFR-S6 | Security | No secrets in the repo, logs, errors, exports, or `VITE_*` variables; CI secret scan | Phase 1, 6 |
| NFR-S7 | Security | Dependency audit in CI; pinned versions; new dependencies avoid releases newer than 14 days | Phase 1 |
| NFR-S8 | Security | Development and production use separate databases, encryption keys, session secrets, admin passwords, provider credentials, and gateway keys; production credentials are never loaded into a local development environment (§6.16) | Phase 1–2, 6 |
| NFR-M1 | Maintainability | TypeScript strict mode across all packages; shared Zod schemas | Phase 1 |
| NFR-M2 | Maintainability | Route handlers stay thin; no circular imports; modules per §6.2 | Phase 1 onward |
| NFR-M3 | Maintainability | Adding a provider that speaks OpenAI format needs only a preset and tests | Phase 4 |
| NFR-M4 | Maintainability | Every bug fix adds a regression test | Ongoing |
| NFR-O1 | Operability | One deployable service, one database, one env-var set | Phase 1 |
| NFR-O2 | Operability | Every request is traceable by request ID across logs and usage | Phase 3 |
| NFR-O3 | Operability | A runbook covers deploy, key rotation, encryption-key rotation, restore, lost-key recovery, and sleeping instances | Phase 6 |
| NFR-H1 | Hosting | Free-tier cold starts, sleep, and quotas are measured and documented; no uptime promises | Phase 6 |
| NFR-H2 | Hosting | Durable state only in Neon, never on the ephemeral filesystem | Phase 1 |
| NFR-C1 | Compatibility | Works with the official OpenAI SDK and at least one UI client | Phase 3, 6 |
| NFR-D1 | Data | Usage retention defaults to 30 days and is configurable | Phase 5 |

---

## 5. Technology stack

| Layer | Choice | Rationale |
|---|---|---|
| Runtime | Node.js 22 LTS, TypeScript (strict) | Mature streaming, one language everywhere |
| API framework | **Fastify** (Express acceptable if you are far more productive in it; do not build an abstraction to support both) | Built-in pino, schema validation, lower overhead, clean streaming and graceful close |
| Fastify plugins | `@fastify/static`, `@fastify/cookie`, `@fastify/rate-limit`, `@fastify/helmet` | Same-origin static hosting and standard protections |
| Validation | Zod (shared package, Fastify type provider) | One schema for server and client |
| Upstream HTTP | `undici` (keep-alive, `AbortSignal`) | Fast streaming control |
| Database | Neon PostgreSQL; pooled URL at runtime, direct URL for migrations | Serverless Postgres, branches for dev |
| ORM and migrations | Drizzle ORM + `pg`, Drizzle Kit | Typed SQL, forward-only migrations |
| Crypto | Node `crypto` (AES-256-GCM, SHA-256, random bytes), `argon2` for admin password | No custom crypto |
| Logging | pino with redaction paths | Structured, fast |
| Frontend | React + TypeScript + Vite, React Router, Tailwind, TanStack Query, React Hook Form + Zod | Standard, light, same-origin |
| Charts | None in MVP (plain tables, sparkline SVG only if needed) | Defer weight |
| Testing | Vitest, Testing Library, autocannon or k6, one Playwright smoke test | Right-sized |
| Tooling | npm workspaces, ESLint, Prettier, madge (cycle check), gitleaks or equivalent | Small debugging surface |
| CI | GitHub Actions: lint, typecheck, test, build, audit, secret scan | Gate every merge |
| Hosting | **Render single web service** (API + built UI) and Neon | One origin, one deploy |

**Hosting note:** verify current free-tier behavior before committing. Free Render services sleep and free Neon computes auto-suspend, so the first request after idle can be slow and a streaming client may time out. For daily use, budget for an always-on Render instance. If you later put the UI on Vercel, use rewrites for `/api/*` and `/v1/*` so the browser still sees one origin; do not use cross-site cookies.

---

## 6. Architecture

### 6.1 Topology

```
                    HTTPS (single origin: https://gw.example.com)
 Clients ───────────────────────────────┐
 (OpenAI SDK, Open WebUI, Cursor, curl) │
                                        ▼
                      ┌─────────────────────────────────────┐
 Browser (admin) ───▶ │  Render Web Service (Node 22 LTS)   │
                      │                                     │
                      │  /            → static React build  │
                      │  /api/admin/* → admin API (session) │
                      │  /v1/*        → inference (Bearer)  │
                      │  /health/*    → live / ready        │
                      │                                     │
                      │  ┌───────────────────────────────┐  │
                      │  │ In-memory state               │  │
                      │  │  • ConfigSnapshot (immutable) │  │
                      │  │  • HealthState (cooldowns)    │  │
                      │  │  • UsageBuffer (bounded)      │  │
                      │  │  • Rate-limit buckets         │  │
                      │  └───────────────────────────────┘  │
                      └──────────────┬──────────────────────┘
                                     │ pooled conn (max 5)
                                     ▼
                              Neon PostgreSQL
                      (config, keys, usage_events)

  Upstream: Provider A / B / C … (HTTPS, undici keep-alive, AbortController)
```

### 6.2 Backend modules

| Module | Responsibility |
|---|---|
| `routes/` | Thin HTTP handlers: `v1/`, `admin/`, `health/` |
| `middleware/` | Request ID, gateway-key auth, admin session auth, validation, rate limits, error handler |
| `services/snapshot/` | Build, swap, patch, and refresh the `ConfigSnapshot`; stale flag; startup retry |
| `services/router/` | Model resolution, planner, executor, cooldowns, deadlines |
| `services/credentials/` | Encryption, decryption, keyring, `Secret` wrapper |
| `services/keys/` | Gateway key generation, hashing, revoke, rotate |
| `services/usage/` | Buffer, batch flush, retention cleanup |
| `providers/` | Preset registry, `ProviderAdapter` interface, `OpenAICompatAdapter` |
| `db/` | Schema, repositories, migrations, transaction helpers |
| `config/` | Validated environment configuration (the only place that reads `process.env`) |
| `observability/` | Logger, redaction, health, counters |

### 6.3 Request lifecycle (`POST /v1/chat/completions`)

1. Assign a request ID; enforce the size limit; validate with Zod (reject unknown or unsupported fields explicitly).
2. Authenticate: parse `gw_<env>_<id>_<secret>` (split on the first three underscores; `<id>` is lowercase base32 and contains no underscore). Reject if `<env>` does not match `APP_ENV`. Look up `<id>` in the snapshot key map, compare the SHA-256 in constant time, and reject if revoked, expired, or out of scope. Register the request in the in-flight registry (for abort-on-revoke), then re-check the revoked flag. There is no separate verification cache; one source of truth makes revocation immediate.
3. Rate-limit per key.
4. Resolve the target model (§6.4).
5. Plan candidates with the pure planner.
6. Acquire a concurrency slot (none free → fast `429` with `Retry-After`).
7. Execute candidates in order under the timeout table (§6.5).
8. Respond: stream or JSON on success; normalized error with a real HTTP status if all candidates fail before commit.
9. Emit one usage event into the buffer, never awaited by the response path.

### 6.4 Model-name resolution

1. `combo/<name>`: a combo. The `combo` prefix is reserved and no provider may use it.
2. `<provider>/<model>`: split on the first slash only (for example `openrouter/meta-llama/llama-3-8b`). Candidates are that provider's enabled accounts that have the model, ordered by account `priority`.
3. Bare model ID: accepted only if exactly one enabled model matches; otherwise `400 ambiguous_model` with canonical names. Never pick silently.
4. `GET /v1/models` lists only canonical names, so clients are never offered an ambiguous ID.

### 6.5 Timeouts and deadlines

| Setting | Default | Applies to |
|---|---|---|
| Global deadline | 60 s | Whole request from receipt until commit, across all attempts |
| Max attempts | 3 | Per request; an account is never tried twice |
| Connect + response-headers timeout | 10 s | Each attempt |
| First-meaningful-event timeout | 15 s | Each streaming attempt |
| Non-streaming attempt timeout | 45 s, capped by remaining deadline | Each attempt |
| Minimum attempt budget | 2 s | An attempt is not started if less than this remains on the global deadline |
| In-request wait between attempts | 0 by default; optional jitter up to 250 ms after a 429; total sleep up to 500 ms | Always capped by remaining deadline minus the minimum attempt budget |
| Mid-stream idle timeout | 30 s | After commit; breach ends the stream with an error event |
| Max stream duration | 10 min | After commit |
| Shutdown drain | 25 s | Graceful shutdown |

Every per-attempt timeout is also capped by the time left on the global deadline.

### 6.6 Streaming and commit rules

- **Commit point:** the moment the first meaningful content is sent to the client. Before commit, fallback is allowed; after commit, it is not.
- **First meaningful event:** the first SSE `data:` event whose parsed delta has non-empty `content`, a reasoning delta (`reasoning_content` or `reasoning`), a tool-call delta, or a non-null `finish_reason` (so legitimately empty completions succeed and reasoning models are not killed while thinking). Before commit, SSE comment lines (for example keep-alives) are discarded without buffering or counting. Other `data:` events (role-only or empty-content chunks, metadata) are held in the pre-commit buffer and flushed with the first meaningful event. The connect/headers timeout is enforced separately from `ttft_timeout`.
- **Preamble overflow (decision):** if the pre-commit buffer reaches **8 non-meaningful `data:` events or 16 KB** without a meaningful event, the attempt **fails before commit** with category `upstream_malformed_stream`: abort the upstream request, discard the buffer, record a failure and cooldown, and fall back to the next candidate. The gateway does not flush the junk preamble to the client and does not disable fallback. Rationale: nothing has been committed, so fallback is still safe, and one rule ("commit only on a meaningful event") stays simple. Tested explicitly in Phases 3 and 4.
- **Headers are held until commit**, so a total failure still returns a real HTTP status and fallback is invisible to the client.
- **After commit:** pipe bytes through, parse only for the final usage chunk and upstream errors, send an SSE comment heartbeat every ~15 s during gaps, set `X-Accel-Buffering: no` and `Cache-Control: no-transform`. Upstream failure ends the stream with an SSE error event followed by `data: [DONE]`.
- Always request `stream_options: { include_usage: true }` upstream where supported, so token counts arrive in the final chunk. If the client did not ask for usage, strip that final usage-only chunk before forwarding it (cheap substring check, then parse only candidate chunks). If the provider omits usage, record token counts as `null`.
- **Failures before commit** (eligible for fallback): non-2xx status, `200` carrying an error body, malformed SSE or JSON, preamble overflow (`upstream_malformed_stream`), connection reset, headers or first-event timeout.

### 6.7 Routing and fallback rules

| Failure | Fall back? | Cooldown |
|---|---|---|
| 429 rate limited | Yes | Honor `Retry-After`, else 30 s growing exponentially to 10 min |
| 5xx, connect error, timeout, reset | Yes | 5 s growing to 5 min after 3 consecutive failures |
| No first meaningful event in time | Yes | Counts as a failure |
| `200` with error or malformed body before commit | Yes | Counts as a failure |
| Upstream 401/403 | Yes (next account); mark `auth_failed` | Until credentials are edited or re-tested |
| 400/422 invalid client request | No: return the error | None |
| Unsupported capability | No: `400` | None |
| Ambiguous model name | No: `400 ambiguous_model` | None |
| Failure after commit | No: error event and `[DONE]` | Counts as a failure |

Idempotency: a timeout does not prove the upstream did nothing, so fallback can duplicate upstream work. Retries are bounded; callers can opt out with `x-gateway-no-retry: 1` or a combo's `allow_fallback: false`.

**Deadline enforcement during fallback**

1. Compute `remaining = global_deadline − elapsed` (monotonic clock) before every attempt and every wait.
2. Do not start an attempt when `remaining < min_attempt_budget` (2 s). Stop and return the final error.
3. Per-attempt timeouts are `min(configured timeout, remaining)`. All attempts derive from one request-level `AbortController`.
4. Fallback to a different account starts immediately; there is no in-request exponential backoff because an account is never retried within one request. Backoff and jitter apply to **cooldown expiry** (so accounts do not all return at once). An optional jitter of up to 250 ms may precede the next attempt after a 429; total in-request sleep never exceeds 500 ms or `remaining − min_attempt_budget`.
5. Upstream `Retry-After` sets that account's cooldown; it is never slept on in-request. A single-candidate combo or direct model returns the normalized `429` with `Retry-After` immediately.
6. Final status mapping: deadline exhausted → `504 deadline_exceeded`; candidates exhausted and every failure was a rate limit → `429 all_candidates_rate_limited` with `Retry-After` set to the soonest cooldown expiry; otherwise → `502 all_candidates_failed`. All include an attempt summary and no secrets.
7. The clock is injectable so tests can use a fake clock.

### 6.8 Provider adapters and outbound hardening

```ts
interface ProviderAdapter {
  id: string;
  chat(req: NormalizedChatRequest, ctx: CallContext): Promise<UpstreamResult>; // stream or JSON
  listModels?(ctx: CallContext): Promise<ModelInfo[]>;
  classifyError(err: unknown, res?: Response): ErrorClass; // retryable | fatal | rate_limited | auth | client
}
```

- **Preset registry** in code (`providers/presets.ts`): ID, display name, fixed base URL, auth style, quirk flags (for example "no `stream_options`", "no `system` role"), discovery support, suggested models. An account stores only the preset ID, label, credentials, and priority.
- **`OpenAICompatAdapter`** is driven only by the preset. If adding a provider needs new adapter code, the abstraction is wrong (write an ADR).
- **Outbound rules:** HTTPS only; `redirect: "error"`; non-stream response size cap (for example 10 MB); never forward the client's `Authorization`.
- **Custom endpoints (backlog):** only with HTTPS and a port allowlist, self-resolved DNS with IP validation on every connection and IP pinning against DNS rebinding, blocking of private/loopback/link-local/metadata ranges (IPv4, IPv6, and IPv4-mapped), no redirects, and admin confirmation.

### 6.9 In-memory state and its limits

| State | Source of truth | Behavior |
|---|---|---|
| `ConfigSnapshot` (accounts, credentials, models, combos, gateway-key map, settings) | Postgres | Loaded at boot; swapped atomically after admin writes; safety refresh every 60 s using `config_version` |
| `HealthState` (cooldowns, failure counters) | Memory only | Resets on restart or sleep; acceptable for one instance |
| Rate-limit buckets | Memory only | Same single-instance limit |
| `UsageBuffer` | Memory → Postgres | Flush every 5 s or 100 rows; capped at about 5,000 rows, drop-oldest with a counter; flush failures retry with backoff and never touch inference |

**Snapshot rules**

1. Every configuration-changing transaction increments `config_version` in the same transaction.
2. A refresh builds and validates a complete snapshot, then swaps atomically. On failure it keeps the last-known-good snapshot, sets `config_stale: true` with its age, and warns in the logs and dashboard. Never swap in partial or default data.
3. Admin writes commit to Postgres first, then patch the in-process snapshot immediately.
4. Decrypted credentials live only inside a `Secret` wrapper whose string, JSON, and inspect output is `[redacted]`.

**Key revocation, expiry, and rotation**

- **Revoke:** commit `revoked_at`, then immediately mark the key revoked in the in-memory key map before the admin request returns, and **abort every in-flight request for that key** (registry `Map<keyId, Set<AbortController>>`). A committed stream ends with an SSE error event (`key_revoked`) and `[DONE]`; an uncommitted request is rejected. A restart reloads the revocation from the database.
- **Race safety:** admission registers the request in the in-flight registry first, then re-checks the revoked flag. A request racing with a revoke is therefore either rejected or registered and aborted; none can slip through after the revoke API returns.
- **Rotate:** create the new key, then set `expires_at` on the old key to `now + grace` (default 24 h; 0 means immediate revoke). Expired keys are rejected with `key_expired`. Expiry does not abort in-flight requests; revocation does.
- **Single-instance limit:** immediate revocation applies to a single running instance. Platform deploys briefly overlap an old and a new instance, so an instance that did not perform the write only learns of it at its next 60 s refresh; avoid key changes during a deploy, and treat 60 s as the worst-case staleness. Running multiple instances is unsupported until shared invalidation (for example Postgres `LISTEN/NOTIFY` or a pub/sub channel) exists.
- **Required tests** (Phase 2 and Phase 6): revoke during concurrent in-flight streams and new requests; rotation while the old key is actively used (old works until `expires_at`, new works immediately, both fail after revoke); revocation after a restart; expiry boundary; a stress test that fires many requests while revoking and asserts none is admitted after the revoke call returns and all in-flight ones are aborted within 1 s.

**Startup and outages:** if the initial snapshot cannot load, the process never starts with defaults. `/health/live` stays OK, `/health/ready` reports not-ready, `/v1/*` returns `503 config_unavailable` with `Retry-After`, and loading retries with backoff (1 s up to a 30 s cap). A warm instance keeps serving through a Neon outage on the last-known-good snapshot while admin writes fail clearly. A cold start during a Neon outage cannot serve requests until the database returns; this is documented and tested. The gateway must not depend on an uptime monitor to wake it.

### 6.10 Security architecture

- **Admin:** single user; `ADMIN_PASSWORD_HASH` (Argon2id) from the environment; login rate limit with progressive lockout; signed stateless cookie (`HttpOnly; Secure; SameSite=Strict`, 7 days); rotating `SESSION_SECRET` logs everyone out; `Origin` check on state-changing routes.
- **Gateway keys:** format `gw_<env>_<id>_<secret>` with `<env>` in `{dev, prod}`, a lowercase-base32 `<id>`, and a 32-byte base64url secret. Store the ID and the SHA-256 of the secret (a fast hash is correct for high-entropy keys; argon2/bcrypt would add latency on every call). Shown once. Optional scope and `expires_at`. A key whose `<env>` does not match `APP_ENV` is rejected as `invalid_api_key`.
- **Credential encryption:** AES-256-GCM, 12-byte random nonce per encryption, **AAD = account ID + key version**, keyring in env (`ENC_KEYS={"v1":"…","v2":"…"}` with a pinned current version), and a re-encrypt script for rotation. The key is also kept offline; losing it means re-entering provider keys.
- **Headers and CORS:** no CORS on admin; `/v1` CORS off by default (add an allowlist only if a browser client needs it); security headers and CSP on the dashboard.
- **Logging:** pino redaction for `authorization`, `apiKey`, `credential*`, `cookie`; upstream error bodies truncated and scrubbed; prompts and completions never logged.
- **Audit:** a small `audit_log` for login, key create/revoke, credential changes, and combo edits, with no secret values.

### 6.11 Data model

Six core tables plus `settings` (key/value jsonb, includes `config_version`) and `audit_log`. UTC timestamps, foreign keys, and indexes on common filters.

| Table | Key columns |
|---|---|
| `provider_accounts` | `id`, `provider` (preset ID), `label`, `credentials_enc` (bytea), `enc_key_version`, `priority`, `enabled`, `status`, `last_checked_at`, `created_at`, `updated_at` |
| `models` | `id`, `provider`, `model_id`, `display_name`, `context_limit`, `capabilities` (jsonb: `{chat, stream, tools, vision}` each `true`/`false`/`null`), `enabled`, `source` |
| `combos` | `id`, `name` (unique, no `combo/` prefix), `description`, `enabled`, `policy` (jsonb: `max_attempts`, `deadline_ms`, `ttft_timeout_ms`, `allow_fallback`, `required_capabilities`, `allow_unknown_capabilities`) |
| `combo_candidates` | `combo_id`, `position`, `provider`, `model_id`, `account_allowlist`, `settings` (jsonb); unique `(combo_id, position)` |
| `api_keys` | `id`, `label`, `key_hash`, `scope` (jsonb), `created_at`, `last_used_at`, `expires_at`, `revoked_at` |
| `usage_events` | `id`, `ts`, `request_id`, `key_id`, `requested`, `selected_provider`, `selected_model`, `account_id`, `status`, `error_category`, `latency_ms`, `ttft_ms`, `tokens_in`, `tokens_out`, `attempts` (jsonb, small), `fallback_count`; indexes on `(ts)` and `(key_id, ts)` |

Notes:

- No rollup tables in the MVP. Overview and Usage summaries are SQL aggregates (counts, error rate, `percentile_cont`) over the retention-bounded `usage_events`. Add a `usage_daily` rollup only if those queries become measurably slow (for example above about 200 ms).
- Retention cleanup runs daily and deletes in batches of about 5,000 rows. Use keyset pagination by `(ts, id)`, not `OFFSET`.
- `last_used_at` on keys is updated at most once per minute per key, from memory.
- Combos referencing unknown models or providers are rejected at write time, in a transaction.

### 6.12 API surface

**Inference (Bearer gateway key)**

- `GET /v1/models`
- `POST /v1/chat/completions`

**Health (no auth, no secrets)**

- `GET /health/live`, `GET /health/ready`

**Admin (session cookie, same origin, `Origin`-checked)**

- `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/me`
- `GET /api/admin/provider-presets`
- `GET/POST /api/admin/providers`, `PATCH/DELETE /api/admin/providers/:id`, `POST /api/admin/providers/:id/test`, `POST /api/admin/providers/:id/refresh-models`
- `GET/POST /api/admin/models`, `PATCH/DELETE /api/admin/models/:id`
- `GET/POST/PATCH/DELETE /api/admin/combos`, `PUT /api/admin/combos/:id/candidates` (atomic reorder)
- `GET/POST /api/admin/keys`, `POST /api/admin/keys/:id/revoke`, `POST /api/admin/keys/:id/rotate`
- `GET /api/admin/usage` (keyset pagination), `GET /api/admin/usage/summary` (SQL aggregates)
- `GET/PATCH /api/admin/settings`

Error shape: `{ "error": { "message", "type", "code", "param" }, "request_id" }`, plus `x-request-id` on every response.

### 6.13 Environment variables

```env
NODE_ENV=production
APP_ENV=prod            # dev | prod; must match the environment recorded in the database
NODE_VERSION=22
PORT=3000
PUBLIC_ORIGIN=https://gw.example.com
DATABASE_URL=<NEON_POOLED_URL>
DATABASE_URL_DIRECT=<NEON_DIRECT_URL_FOR_MIGRATIONS>
ENC_KEYS={"v1":"<32-byte-base64>"}
ENC_CURRENT_VERSION=v1
SESSION_SECRET=<LONG_RANDOM>
ADMIN_PASSWORD_HASH=<ARGON2ID_HASH>
MAX_UPSTREAM_CONCURRENCY=32
USAGE_RETENTION_DAYS=30
```

Validate with Zod at startup and exit with a clear, secret-free message on failure. Keep production and development databases and keys separate. Never put secrets in `VITE_*` variables.

### 6.14 OpenAI-compatible API contract

`docs/api-contract.md` is the source of truth; this section is its summary. Every request field falls into exactly one class:

- **Forwarded:** validated, then sent to the provider.
- **Ignored and reported:** accepted so common clients do not break, not forwarded, and named in the `x-gateway-ignored-fields` response header.
- **Rejected:** `400 invalid_request` (or `unsupported_capability` / `unsupported_parameter`) with `param` set.

Nothing is dropped silently. **Unknown fields** are rejected by default (`unknown_fields = reject`). The setting `ignore_and_report` exists for client compatibility; the Phase 3 UI-client test decides whether it is needed, and every field a real client sends is recorded in the contract doc.

**Endpoints**

| Endpoint | Status |
|---|---|
| `GET /v1/models`, `GET /v1/models/{id}` | MVP; canonical names only (`combo/…`, `provider/model`) |
| `POST /v1/chat/completions` | MVP; streaming and non-streaming |
| `/v1/embeddings`, `/v1/completions`, `/v1/responses`, `/v1/images/*`, `/v1/audio/*` | Not supported: `404 unsupported_endpoint` until built |

**Chat-completions request fields**

| Field | Class | Rules |
|---|---|---|
| `model` | Required | String resolved per §6.4 |
| `messages` | Required | 1 to 200 messages (configurable); roles `system`, `developer`, `user`, `assistant`, `tool`. `developer` is mapped to `system` for presets without that role (quirk flag). Text parts always accepted; `image_url` parts only if the target has `vision: true`, else `unsupported_capability`; audio and file parts rejected |
| `stream` | Forwarded | Boolean, default `false` |
| `stream_options` | Partial | Only `include_usage` accepted; other keys rejected. The gateway always requests usage upstream for metering (§6.6) |
| `max_tokens`, `max_completion_tokens` | Forwarded | Integer from 1 to `MAX_OUTPUT_TOKENS` (default 16384). Above the cap → `400` (never silently clamped). If both are set and differ → `400`. Mapped to the provider's expected name via the preset |
| `temperature` | Forwarded | 0 to 2 |
| `top_p` | Forwarded | 0 to 1 |
| `stop` | Forwarded | String or up to 4 strings |
| `presence_penalty`, `frequency_penalty` | Forwarded | −2 to 2 |
| `seed` | Forwarded | Integer |
| `reasoning_effort` | Forwarded | Only to presets that declare support |
| `tools` | Forwarded | Function tools only, up to 128; requires `tools` capability |
| `tool_choice`, `parallel_tool_calls` | Forwarded | Require `tools`; `tool_choice` is `none`, `auto`, `required`, or a named function |
| `response_format` | Partial | `text` always; `json_object` and `json_schema` only when the preset declares support, else the candidate is ineligible |
| `n` | Restricted | Omitted or `1`; greater than 1 → `400` |
| `user`, `store`, `metadata`, `service_tier` | Ignored and reported | Not forwarded |
| `logprobs`, `top_logprobs`, `logit_bias`, `modalities`, `audio`, `prediction`, `web_search_options` | Rejected | `400` naming the field |
| `functions`, `function_call` (deprecated) | Rejected | `400` with a hint to use `tools` / `tool_choice` |

**Parameter support is part of eligibility.** Each preset declares which optional parameters it supports. A candidate that does not support a parameter present in the request is excluded by the planner. If that leaves no candidate, the request fails with `400 unsupported_parameter`.

**Token limits and context.** The gateway has no tokenizer. Input size is bounded by the 1 MB body limit. When the upstream reports a context-length error, it maps to `400 context_length_exceeded` without fallback in the MVP (context-aware routing using `models.context_limit` is a backlog item). Combos may set default values for omitted fields (for example `temperature`); defaults never override client-provided values.

**Tool calling.** The gateway never executes tools. `tools`, `tool_choice`, assistant `tool_calls`, `role: tool` messages, and streamed tool-call deltas pass through unchanged, and tool-call IDs are not rewritten. The gateway is stateless, so successive turns of one conversation may be served by different providers after a fallback. Combos meant for tool use should list only providers with verified `tools: true` and keep `allow_unknown_capabilities: false`.

**Response contract**

- **Non-streaming:** an OpenAI `chat.completion` object. `model` is the canonical served name (`provider/model`). `usage` is passed through; if the provider omits it, the field is omitted, never fabricated. `finish_reason` and `system_fingerprint` pass through.
- **Streaming:** `text/event-stream` of `chat.completion.chunk` objects, then `data: [DONE]`. A final usage chunk is forwarded only if the client set `stream_options.include_usage`. After commit, a failure sends `data: {"error": {"message", "type", "code"}}` followed by `data: [DONE]`.
- **Headers:** `x-request-id`, `x-gateway-provider`, `x-gateway-model`, `x-gateway-attempts`, and `x-gateway-ignored-fields` when applicable. Holding response headers until commit (§6.6) means the serving provider is known when headers are sent.
- **Errors:** `{ "error": { "message", "type", "code", "param" }, "request_id" }`, with `Retry-After` on `429` and `503`.

**SDK retry interplay.** The official OpenAI SDKs retry connection errors, `408`, `409`, `429`, and `5xx` by default (twice). One logical call can therefore reach the gateway up to three times, and each can trigger fallback and duplicate upstream work. The gateway returns `Retry-After` and documents recommended client settings (for example a low `max_retries`). Tests run the SDK once with defaults and once with `max_retries=0` to assert exact attempt counts.

**Compatibility test matrix**

| Client | Cases |
|---|---|
| Official SDK, Node and Python | Non-stream; stream; stream with `include_usage`; single and parallel tool calls with a tool-result round trip; `json_object` where supported; `max_completion_tokens`; `models.list` and `retrieve`; error mapping for `400`, `401`, `404`, `429`; mid-stream abort aborts the upstream; Unicode and emoji across chunk boundaries; large prompt |
| One real UI client (Open WebUI or Cursor) | Connect with base URL and key; model list shows combos and canonical names; streaming chat; stop button aborts the upstream; auto-generated chat titles (small non-stream calls); multi-turn history; tool use if the client supports it; log every extra field the client sends and decide ignore vs reject per field |
| Contract tests (CI, fake upstream) | One golden fixture per field class; every rejected field returns `400` with `param`; every ignored field is reported in the header; no forwarded field exists outside the contract |

### 6.15 Performance benchmark specification

The targets are **measured**, not assumed. Results go in `docs/benchmarks.md` with date, commit SHA, and conditions.

**Targets and metrics**

| Target | Definition | Pass criterion |
|---|---|---|
| Gateway overhead (NFR-P1) | Latency through the gateway minus latency direct to the fake upstream, from the same load generator, paired runs (non-streaming) | p95 under 20 ms |
| TTFT overhead (NFR-P4) | Time to first meaningful event through the gateway minus direct (streaming) | p95 under 30 ms |
| Memory (NFR-P2) | RSS sampled every second during the soak; also record idle baseline and RSS at minute 2 vs minute 10 | Max under 256 MB; no monotonic growth |
| Event-loop health | `monitorEventLoopDelay` p99 | Under 50 ms |
| Errors | Non-injected failures | 0 |

**Workload profiles** (fake upstream is deterministic; load generator and fake upstream run on separate hosts from the gateway, same region)

| Profile | Request | Upstream behavior | Concurrency | Duration |
|---|---|---|---|---|
| A: small chat | About 1 KB body (about 200 tokens) | Non-stream, 100 ms delay, 100-token reply | 1, 10, 20 | 5 min each |
| B: streaming soak | About 2 KB body | First event at 200 ms, 600 tokens at about 30 tokens/s (about 20 s per stream), usage in the final chunk | 20 concurrent, sustained | 10 min |
| C: large prompt | About 256 KB body | Non-stream, 200-token reply | 5 | 3 min |
| D: limit behavior | Profile B | As B | 32 (the cap) and 64 | 3 min each; verifies fast `429`, bounded memory |
| E: fallback | Profile A | Primary returns `429` 100% (run 1) or never sends a first event (run 2), secondary healthy | 10 | 3 min; verifies the deadline holds (§6.7) |

**Conditions**

- Warm-up of 60 s excluded; each profile run 3 times; report median of p50/p95/p99 with min and max.
- Overhead is computed from paired direct and via-gateway runs, so network latency cancels out.
- Record: Node version, `NODE_ENV=production`, log level `info`, concurrency cap, DB pool size, gateway commit SHA, TLS on or off, CPU and RAM of the host, Render plan and region, load-generator host and region.
- Two environments: a local reference machine, with containers limited by `--cpus` and `--memory` to approximate the Render plan, used for regression; and the **deployed Render instance of the plan you intend to run**, which decides pass or fail. Free-tier CPU can be throttled, so results apply only to the tested plan.
- Tools: autocannon for non-streaming throughput; a small custom Node client in `tools/bench` for SSE, because it must measure first-event time and per-stream timing.
- If a target is missed: profile (`--cpu-prof`), fix, and re-measure. A target may be revised only with the evidence recorded in `docs/benchmarks.md`; it is never silently dropped.

### 6.16 Environments and secrets separation

| | Local development | Production |
|---|---|---|
| Database | Dev Neon project (or local Postgres) | Separate Neon production project |
| Upstream | `fake-upstream`; real providers only with separate dev keys | Real provider credentials |
| `ENC_KEYS`, `SESSION_SECRET`, `ADMIN_PASSWORD_HASH` | Dev-only values in untracked `.env.development` | Production-only values in Render env vars and the password manager |
| Gateway keys | `gw_dev_…` | `gw_prod_…` |
| `APP_ENV` | `dev` | `prod` |

Rules:

1. **Never seed production credentials into a local development environment.** Never copy a production database or dump into dev.
2. **Environment guard:** bootstrap writes `settings.environment`. On startup, if `APP_ENV` differs from it, the service refuses to start. A reachable but not-bootstrapped database leaves the service not-ready (`bootstrap_required`). Keys whose `<env>` marker differs from `APP_ENV` are rejected.
3. **Bootstrap runs in a production context** (a Render one-off job or shell, using the production keyring in place). Provider credentials are entered through a stdin prompt, never CLI flags, files, or shell history. If your plan has neither (verify), use the runbook's *operator-session* exception: a clean terminal, production variables loaded for that session only from the password manager (never from the dev checkout's `.env`), and a documented record of the session.
4. **Dev seeding** (`npm run seed:dev`) uses fake data and dev provider keys only.
5. **Restore tests** never load the production encryption key on a dev machine. Verify schema, row counts, and `config_version` anywhere; verify decryption only in a production context.
6. **Never reuse** admin passwords, session secrets, encryption keys, or gateway keys across environments.
7. **CI holds no production secrets**, except an optional migration job inside a protected environment with manual approval.
8. If a production secret ever appears in a dev log, repo, or chat, rotate it immediately (§9.6).

---

## 7. Implementation rules

These rules apply to every phase and every pull request.

### 7.1 Request-path rules

| ID | Rule |
|---|---|
| R-1 | No database I/O and no heavy synchronous crypto on the inference path. Argon2 runs only at login. |
| R-2 | Every outbound call has a timeout and an `AbortSignal`. Every queue, buffer, pool, and retry loop has an explicit cap. |
| R-3 | Never buffer a whole completion. Never `await` a usage write on the response path. Release concurrency slots in `finally`. |
| R-4 | After commit, never switch providers. Before commit, never expose partial output. |
| R-5 | Never drop a field silently. Every request field is forwarded, rejected, or ignored-and-reported per the API contract (§6.14); unknown fields follow the `unknown_fields` setting. |

### 7.2 Security rules

| ID | Rule |
|---|---|
| R-6 | Secrets exist in plaintext only inside the `Secret` wrapper in memory. They never appear in logs, errors, responses, exports, screenshots, or `VITE_*` variables. |
| R-7 | Validate all external input with Zod at the boundary; use parameterized queries only. |
| R-8 | Never accept provider credentials on inference requests; never forward client auth upstream. |
| R-9 | Only `config/` reads `process.env`. No ad-hoc environment access elsewhere. |
| R-10 | No admin route ships before the authentication that protects it. |
| R-11 | New dependencies need a reason, a pinned version, and an audit check; avoid releases newer than 14 days. |

### 7.3 Data and migration rules

| ID | Rule |
|---|---|
| R-12 | Migrations are forward-only and reviewed. Never edit an applied migration. Never run migrations at app startup. Prefer expand-then-contract for breaking changes. |
| R-13 | Never reset, drop, or reseed production data automatically. |
| R-14 | Every config write is a transaction that bumps `config_version`. |
| R-15 | The service never boots with default configuration when the database is unreachable. |

### 7.4 Code-structure rules

| ID | Rule |
|---|---|
| R-16 | TypeScript strict; no `any` without a justification comment. |
| R-17 | Route handlers stay thin; logic lives in services. No circular imports (enforced by madge in CI). |
| R-18 | Errors are thrown as typed `GatewayError(code, status, message, retryable)` and handled by one global handler; upstream bodies are never returned raw. |
| R-19 | The router is pure and table-driven wherever possible: planner and fallback classification are plain functions with unit tests. |
| R-20 | Adding a provider = adding a preset plus tests. If it needs adapter code, write an ADR first. |

### 7.5 Process rules

| ID | Rule |
|---|---|
| R-21 | **Evidence gate:** a backlog feature is built only when the dogfood log or a failing acceptance test shows a need. |
| R-22 | Trunk-based development with small pull requests; CI (lint, typecheck, test, build, audit, secret scan, cycle check) must pass before merge. |
| R-23 | Every bug fix adds a regression test. Every routing rule has a table-driven test. |
| R-24 | Behavior changes update the runbook or docs in the same pull request. Significant decisions get a short ADR. |
| R-25 | Each phase ends with its exit checklist verified and a git tag (`phase-N-done`). |
| R-26 | Frontend: no secrets in the browser; every page has loading/empty/success/error states; every list is paginated; no polling faster than 30 s; use TanStack Query for server state. |
| R-27 | Logging: one structured line per request with request ID, key label, selected provider/model, outcome, and latency; never prompts. |

### 7.6 Task-level definition of done

A task is done only when: code merged with tests passing in CI, validation and error paths covered, no secrets in logs verified, docs or runbook updated if behavior changed, and its exit-checklist items demonstrated (not assumed).

### 7.7 Environment, contract, deadline, and deployment rules

| ID | Rule |
|---|---|
| R-28 | Development and production never share secrets, databases, or keys. Production credentials are never loaded into a dev environment (§6.16). The environment guard must stay enabled. |
| R-29 | Every accepted, ignored, and rejected field is listed in `docs/api-contract.md` and has a contract test. A contract change updates the doc and tests in the same pull request. |
| R-30 | Every wait and attempt is computed from the remaining global deadline using a monotonic clock. No retry timer is created without a deadline check. |
| R-31 | A performance claim needs a recorded benchmark per §6.15. A target is revised only with evidence in `docs/benchmarks.md`. |
| R-32 | Any change to key handling must pass the full revocation, expiry, and rotation test suite (§6.9). |
| R-33 | Migrations are backward compatible with the code that is still running (expand first, contract in a later release). Production infrastructure changes are recorded in the runbook. |

---

## 8. Phase-by-phase implementation

Effort is a rough estimate in days of focused solo work. Phases are sequential; do not start a phase until the previous exit checklist passes. The first real authenticated completion on the deployed gateway comes **before** admin login and the dashboard.

| Phase | Name | Effort |
|---|---|---|
| 0 | Decision spike | 0.5–1 day |
| 1 | Foundation and early deploy | 2 days |
| 2 | Data, secrets, gateway keys | 3 days |
| 3 | First authenticated completion (incl. API contract) | 4–5 days |
| 4 | Second provider, combos, fallback | 4 days |
| 5 | Admin auth and minimal dashboard | 5 days |
| 6 | Harden and dogfood | 4 days + 1–2 weeks of use |
| 7 | Evidence-gated backlog | As needed |

**Estimated total to MVP:** roughly 4 weeks of focused solo work, plus one to two weeks of daily use.

---

### Phase 0 — Decision spike (0.5–1 day)

**Goal:** decide, with evidence, whether to adapt FreeLLMAPI (or another existing codebase) or start clean.

**Tasks**

| # | Task | Details |
|---|---|---|
| 0.1 | Inventory the candidate repo | License, folder structure, dependencies, test coverage, Node version, deployment assumptions |
| 0.2 | Check coupling | List all SQLite-specific SQL, schema, transactions, and sync-DB assumptions |
| 0.3 | Evaluate behavior | Run it; test streaming, error handling, cancellation, and dashboard responsiveness |
| 0.4 | Build the feature matrix | Each feature marked reuse, modify, replace, or defer; no feature assumed to exist until verified |
| 0.5 | Record baselines | Cold start time, idle and loaded memory, build time and RAM, test status |
| 0.6 | Write ADR-001 | Build-vs-adapt decision; rule of thumb: if more than about 40% would be rewritten (SQLite to Postgres, in-memory snapshot, router), start clean and borrow ideas |
| 0.7 | Protect the starting point | Create a branch and tag the untouched repo; confirm rollback path |

**Deliverables:** ADR-001, feature matrix, baseline numbers.

**Exit checklist**

- [ ] Written decision with file-level evidence
- [ ] No feature assumed without verification
- [ ] Rollback path exists

---

### Phase 1 — Foundation and early deploy (2 days)

**Goal:** a deployable skeleton with CI, health checks, safe config, and a live HTTPS URL.

**Tasks**

| # | Task | Details |
|---|---|---|
| 1.1 | Scaffold monorepo | npm workspaces: `apps/api`, `apps/web`, `packages/shared`, `tools/fake-upstream`, `scripts`, `docs` |
| 1.2 | Tooling | TypeScript strict base config, ESLint, Prettier, Vitest, madge (cycle check), secret scanner, `.env.example`, `.gitignore` for secrets |
| 1.3 | Shared package | Zod schemas, error-code constants, shared types |
| 1.4 | Config module | Zod-validated env; only module reading `process.env`; safe, secret-free startup errors; exit non-zero on invalid config |
| 1.5 | API skeleton | Fastify app with `helmet`, `cookie`, `rate-limit`, static serving, request ID plugin |
| 1.6 | Observability | pino with redaction paths; one request log line; global error handler returning the normalized error shape |
| 1.7 | Health endpoints | `/health/live` (process only); `/health/ready` (snapshot loaded and DB success within N seconds; stubbed until Phase 2; no DB query per probe) |
| 1.8 | Graceful shutdown | SIGTERM handling: stop accepting, drain in-flight, close resources, enforce a deadline |
| 1.9 | Web placeholder | Vite React app built and served by Fastify from the same origin |
| 1.10 | CI pipeline | GitHub Actions: lint, typecheck, test, build, `npm audit`, secret scan, cycle check |
| 1.11 | Provision hosting | Follow §9.1–§9.3: separate Neon production project with migration and runtime roles, Render web service with build/start commands, health check on `/health/live`, `APP_ENV=prod`, and secrets generated per §9.3; migrations are a separate step, never in the start command |
| 1.12 | First deploy | Deploy over HTTPS per §9.3; verify placeholder, `/health/live`, and logs (the service is expected to be not-ready until bootstrap) |
| 1.13 | Docs skeleton | `docs/runbook.md`, `docs/adr/`, `docs/threat-model.md` stubs |
| 1.14 | Environment files | `.env.development.example` and `.env.production.example` with placeholders only; local dev points at the fake upstream and a dev database; `.gitignore` blocks real env files |

**Tests:** config validation (missing/invalid vars), error handler shape, request ID propagation, redaction of sensitive fields, shutdown drain.

**Deliverables:** live URL, green CI, docs skeleton.

**Exit checklist**

- [ ] Independent builds work for API and web
- [ ] Invalid config fails startup with a clear, secret-free message
- [ ] Public HTTPS URL serves the placeholder and health checks
- [ ] CI runs lint, typecheck, tests, build, audit, secret scan
- [ ] Log redaction verified by a test

---

### Phase 2 — Data, secrets, gateway keys (3 days)

**Goal:** durable configuration in Neon, encrypted credentials, hashed and instantly revocable gateway keys, and safe startup behavior. No admin HTTP routes yet.

**Tasks**

| # | Task | Details |
|---|---|---|
| 2.1 | Neon setup | Separate Neon projects for dev and production (§6.16); pooled runtime URL and direct migration URL; a migration (owner) role and a DML-only runtime role in production |
| 2.2 | Schema | Drizzle schema for the six core tables, `settings`, `audit_log`; foreign keys, uniques, indexes; first migration |
| 2.3 | DB client | `pg` pool (max 5, 5 s acquire timeout), statement timeouts, bounded reconnect, no destructive startup behavior |
| 2.4 | Repositories | Typed repos and a transaction helper that bumps `config_version` in the same transaction |
| 2.5 | Credential encryption | AES-256-GCM, random 12-byte nonce, AAD = account ID + key version, versioned keyring from env; wrong-key and tamper tests |
| 2.6 | `Secret` wrapper | Redacts in `toString`, `toJSON`, and inspect; used for all decrypted credentials |
| 2.7 | Gateway keys | Generate `gw_<env>_<id>_<secret>`; store ID and SHA-256 hash; optional `expires_at`; show the raw key once; revoke and rotate (with grace period) functions |
| 2.8 | Snapshot manager | Build and validate a full snapshot, atomic swap, 60 s version-based refresh, last-known-good, stale flag, never log decrypted values |
| 2.9 | Immediate revocation | Commit `revoked_at`, then patch the in-memory key map before returning; abort all in-flight requests for the key via the in-flight registry; double-check after registration to close the race; reload from DB after restart (§6.9) |
| 2.10 | Startup and outage behavior | Not-ready until the first snapshot loads; bounded backoff (1 s to 30 s); `/v1/*` returns `503 config_unavailable`; never default config |
| 2.11 | Readiness wiring | `/health/ready` reflects snapshot loaded and recent DB success |
| 2.12 | Bootstrap and dev seed | `npm run bootstrap` (production context) writes `settings.environment`, creates the first gateway key, and adds the first provider credential via a stdin prompt, never flags, files, or shell history. Preferred: a Render one-off job or shell using the production keyring in place; if unavailable on your plan (verify), use the runbook's operator-session exception (§6.16). `npm run seed:dev` creates fake data and dev keys only. Production credentials are never loaded into dev |
| 2.13 | Backup and restore | Document the backup approach (verify Neon's current retention; add a scheduled encrypted `pg_dump` if needed); restore into a separate scratch database and verify schema, row counts, and `config_version`; verify decryption only in a production context, never by loading the production key on a dev machine |
| 2.14 | Runbook draft | Encryption-key backup and loss recovery, key rotation steps |
| 2.15 | Environment guard | Refuse to start if `APP_ENV` differs from `settings.environment`; remain not-ready with `bootstrap_required` when the database is reachable but not bootstrapped; reject keys with a mismatched `<env>` marker |
| 2.16 | Migration mechanism | Implement `npm run migrate` using the direct URL; wire it per §9.2 (Render pre-deploy command if available, otherwise a protected-environment CI job with manual approval); test it on dev |

**Tests:** encryption (wrong key, tampered ciphertext, AAD mismatch, key-version rotation); key generation, hashing, constant-time compare, env-marker mismatch; **revocation suite (§6.9):** revoke during concurrent in-flight streams and new requests, rotation while the old key is in use (old works until `expires_at`, new works immediately), revocation after a restart, expiry boundary, and a race stress test (none admitted after the revoke call returns; in-flight aborted within 1 s); snapshot refresh failure keeps last-known-good and sets stale; cold start with DB down stays not-ready then recovers; `bootstrap_required` state; environment guard refuses a mismatched `APP_ENV`; migration from an empty database; transaction rollback leaves `config_version` unchanged.

**Deliverables:** migrations, repositories, crypto and key services, snapshot manager, bootstrap and dev-seed scripts, environment guard, restore evidence.

**Exit checklist**

- [ ] Records survive restart and redeploy
- [ ] No destructive startup behavior; migrations run only in the controlled step
- [ ] Credentials encrypted; gateway keys hashed
- [ ] Revoked key rejected immediately and after a restart
- [ ] Cold start during DB outage stays not-ready and self-recovers
- [ ] Failed refresh keeps the last-known-good snapshot and sets the stale flag
- [ ] Restore tested in a separate scratch database (decryption verified only in a production context)
- [ ] Revocation, rotation-with-old-key-in-use, and revocation-after-restart tests pass, and the single-instance limitation is documented
- [ ] Environment guard blocks a mismatched `APP_ENV`, database, or key prefix
- [ ] No production credential has ever been loaded into a dev environment

---

### Phase 3 — First authenticated completion (4–5 days)

**Goal:** a real client gets streaming and non-streaming completions from the **deployed** gateway using a gateway key, with failure injection proving robustness.

**Tasks**

| # | Task | Details |
|---|---|---|
| 3.0 | Define and freeze the API contract | Write `docs/api-contract.md` from §6.14 (forwarded, ignored-and-reported, and rejected fields; streaming; tool calling; token limits; model options; error shapes) and golden fixtures in `tests/contract/` **before** coding the endpoints |
| 3.1 | Provider types and preset | `ProviderAdapter` interface, preset registry, first preset (OpenAI-compatible provider) |
| 3.2 | `OpenAICompatAdapter` | Preset-driven; undici with keep-alive; `redirect: "error"`; response-size cap; never forwards client auth |
| 3.3 | Gateway auth middleware | Parse `gw_<env>_<id>_<secret>`, enforce the env marker, snapshot lookup, constant-time hash compare, revoked/expired/scope checks, per-key rate limit, in-flight registry for abort-on-revoke |
| 3.4 | Request validation | Zod schemas generated from the contract: field classes (forward / ignore-and-report / reject), `unknown_fields` setting, value ranges, `max_tokens` cap (reject above, never clamp), message/tool/stop caps, body size limit, `param` on validation errors, `x-gateway-ignored-fields` header |
| 3.5 | Concurrency limiter | Cap 32; fast `429` with `Retry-After`; release in `finally` |
| 3.6 | Non-streaming path | Attempt timeout, global deadline, malformed-body classification |
| 3.7 | Streaming path | Hold headers until commit; first-meaningful-event detection (content, reasoning, tool-call delta, or `finish_reason`); discard SSE comments pre-commit; **fail the attempt on preamble overflow** (8 non-meaningful `data:` events or 16 KB) so fallback stays possible; byte passthrough after commit; strip the upstream usage chunk if the client did not request it; heartbeat; SSE error event and `[DONE]` after commit; abort on client disconnect |
| 3.8 | Error normalization | OpenAI-shaped errors; stable codes (Appendix A); upstream bodies scrubbed and truncated |
| 3.9 | `GET /v1/models` | Canonical `provider/model` names for the key's scope |
| 3.10 | Request log line | One structured line per request (ID, key label, provider/model, outcome, latency); no prompts. Usage persistence arrives in Phase 5 |
| 3.11 | Fake upstream server | `tools/fake-upstream` with configurable delay, 429, 5xx, malformed JSON/SSE, error body on `200`, mid-stream disconnect, slow first meaningful event, preamble-only events |
| 3.12 | Test suite | Unit and integration tests against the fake upstream (see below) |
| 3.13 | Deploy and compatibility tests | Deploy, then run the §6.14 matrix: official SDK (Node and Python, once with default retries and once with `max_retries=0`) and one real UI client. Record every extra field the UI client sends in `docs/api-contract.md` and decide ignore vs reject. Add the `npm run smoke` script (health, models, non-stream, stream) |

**Tests:** success, invalid input, upstream timeout, upstream auth failure, upstream 429, 5xx, malformed JSON, malformed SSE, `200` with error body, client disconnect aborts upstream, upstream disconnect after content produces error event and `[DONE]`, preamble events not counted as first token, **preamble overflow (8 events or 16 KB) fails before commit with `upstream_malformed_stream`**, reasoning-only prefix counts as meaningful, SSE comments discarded and not counted, usage chunk stripped when not requested, missing usage in final chunk yields `null` counts, concurrency cap returns `429`, revoked key rejected, **contract tests: every rejected field returns `400` with `param`, every ignored field is reported in the header, unknown-field behavior follows the setting, `max_tokens` above the cap is rejected**, no secrets in logs.

**Deliverables:** working `/v1` endpoints on the deployed service, fake upstream tool, test suite.

**Exit checklist**

- [ ] A real client streams through the deployed gateway using one gateway key
- [ ] Client disconnect aborts the upstream and frees the slot
- [ ] Provider failures never crash the process
- [ ] No database I/O on the request path (verified by a test or query counter)
- [ ] All failure-injection tests pass
- [ ] `docs/api-contract.md` exists and the contract tests pass
- [ ] The SDK (Node and Python) and one UI client pass the §6.14 matrix against the deployed gateway
- [ ] Every rejected field has a test; the UI client's extra fields are recorded and decided

---

### Phase 4 — Second provider, combos, fallback (4 days)

**Goal:** two providers behind one API, deterministic combos, and safe, bounded fallback.

**Tasks**

| # | Task | Details |
|---|---|---|
| 4.1 | Second provider | Add a second OpenAI-compatible provider by preset only; if code is required, stop and write an ADR |
| 4.2 | Model catalog | Populate `models` with capabilities (tri-state) via seed/CLI; manual entries supported; disabled models excluded |
| 4.3 | Model-name resolution | `combo/`, `provider/model` (first-slash split), unique bare IDs, `ambiguous_model` and `model_not_found` errors; `/v1/models` lists canonical names only |
| 4.4 | Combo schema and validation | Policy fields, candidates, unknown-model rejection, transactional writes via CLI/seed (admin API arrives in Phase 5) |
| 4.5 | Planner | Pure function; exclude disabled, cooldown, capability-ineligible, and already-tried accounts; order by combo position then account priority; unit tests table-driven |
| 4.6 | Health state | In-memory cooldowns with exponential backoff and jitter; honor `Retry-After`; half-open probe on expiry; `auth_failed` marking |
| 4.7 | Executor | Per-attempt timeouts `min(configured, remaining)`, first-meaningful-event timeout, one request-level `AbortController`, injectable monotonic clock, `max_attempts`, minimum attempt budget (2 s), jitter capped at 250 ms / 500 ms total, final status mapping (§6.7), fallback only before commit |
| 4.8 | Capability checks | Reject unsupported capabilities with `400`; unknown passes only if the combo opts in |
| 4.9 | Opt-out and policy | `x-gateway-no-retry` header and `allow_fallback: false` produce exactly one attempt |
| 4.10 | Key scopes | Enforce per-key allowed combos/models |
| 4.11 | Idempotency docs | Document that fallback can duplicate upstream work |
| 4.12 | Real-provider verification | Run the combo against two real providers; record verified capabilities |

**Tests:** healthy primary selected; 429 triggers next candidate and sets cooldown; 5xx and timeout fallback; slow-first-event fallback within the deadline; error body on `200` fallback; **preamble overflow triggers fallback**; no account tried twice; no fallback after commit; `no_retry` single attempt; ambiguous and unknown names; slash-containing model IDs; capability and parameter-support rejection; key scope enforcement; deterministic planner output for identical inputs; **deadline suite with a fake clock: repeated 429s from every candidate (returns `429 all_candidates_rate_limited` with `Retry-After`), 429 then success, slow first token on every candidate, provider timeouts, a single-candidate combo returning 429 immediately; assert total elapsed never exceeds the deadline plus 250 ms and no attempt starts when less than 2 s remain.**

**Deliverables:** two providers live, combos usable through `/v1`, tested router.

**Exit checklist**

- [ ] Healthy primary is used; simulated failures trigger the next eligible candidate
- [ ] No candidate retried repeatedly; deadline and attempt budget enforced
- [ ] No provider switching after commit
- [ ] Unsupported capabilities and ambiguous names fail clearly
- [ ] Routing is deterministic and fully unit-tested
- [ ] Retry delays and fallback attempts never exceed the remaining global deadline (fake-clock suite passes)

---

### Phase 5 — Admin auth and minimal dashboard (5 days)

**Goal:** a secure single-user dashboard that manages everything the CLI did, plus usage visibility, without charts or rollups.

**Tasks**

| # | Task | Details |
|---|---|---|
| 5.1 | Admin authentication | Argon2id verify, login rate limit with progressive lockout, signed stateless cookie (`HttpOnly; Secure; SameSite=Strict`, 7 days), `Origin` check on state-changing routes, logout |
| 5.2 | Admin API | Endpoints from §6.12 with Zod validation, pagination, and the audit log; credentials never returned; key rotation accepts a grace period; revoking aborts in-flight requests |
| 5.3 | Provider actions | Create from preset, edit, enable/disable, delete, test-connection (safe, bounded), on-demand model refresh |
| 5.4 | Usage buffer | Bounded buffer (about 5,000), flush every 5 s or 100 rows, batched inserts, drop-oldest with counter, retry with backoff, flush on shutdown |
| 5.5 | Usage queries | Keyset-paginated list with filters; SQL summary aggregates (counts, error rate, `percentile_cont` latency) |
| 5.6 | Retention job | Daily batched delete (about 5,000 rows per statement) honoring `USAGE_RETENTION_DAYS` |
| 5.7 | Frontend foundation | Router, auth guard, API client, TanStack Query setup, layout, shared state components (loading, empty, error) |
| 5.8 | Dashboard pages | Build in this order: Providers, Keys, Models, Combos (ordered fallback editor with atomic reorder and capability warnings), Usage, Overview, Settings |
| 5.9 | Stale and outage banner | Show `config_stale` and database-unreachable states |
| 5.10 | Security headers and CSP | Strict CSP and headers for the dashboard; confirm no secrets in the bundle |
| 5.11 | End-to-end smoke test | Playwright: log in, add provider, create combo, call with a gateway key, revoke the key, call fails |

**Tests:** unauthenticated admin calls fail; wrong password and lockout; `Origin` check blocks cross-origin writes; credentials never in any response; usage flush failure does not affect inference; buffer cap and drop counter; retention deletes in batches; pagination correctness; page states render; combo reorder is atomic.

**Deliverables:** deployed dashboard, usage persistence, e2e smoke test.

**Exit checklist**

- [ ] Admin routes protected; login protections verified
- [ ] Credentials never returned or displayed
- [ ] Usage-write failure does not break inference
- [ ] Lists paginated; no fast polling; all pages have the four states
- [ ] Prompts and completions not stored
- [ ] Playwright smoke test passes against the deployed service

---

### Phase 6 — Harden and dogfood (4 days + 1–2 weeks of use)

**Goal:** prove the targets, rehearse failures, finish the operational docs, and learn from real use.

**Tasks**

| # | Task | Details |
|---|---|---|
| 6.1 | Benchmarks | Freeze profiles A–E and run them per §6.15 on the local reference (container-limited) and on the deployed Render plan, 3 runs each; publish `docs/benchmarks.md` with hardware/runtime, commit SHA, paired overhead results, RSS series, and event-loop lag; pass or fail against NFR-P1, P2, and P4 |
| 6.2 | Failure drills | Neon outage while warm; **cold start during a Neon outage**; Render restart during streams; provider 429 storms; slow-first-token and idle-timeout behavior behind the platform proxy |
| 6.3 | Hosting measurements | Free-tier cold-start time, client timeout behavior, always-on comparison; record decision on paid always-on |
| 6.4 | Real-client compatibility | Official SDK plus Open WebUI or Cursor against the deployed gateway; log and fix quirks via preset flags |
| 6.5 | Security review | Checklist from §6.10; dependency audit; secret scan of repo and logs; CSP and cookie verification; log review for leakage |
| 6.6 | Rotation and recovery tests | Re-run the revocation suite against the deployed gateway (concurrent load, rotation with the old key in use, revocation after restart); encryption-key rotation with the re-encrypt script (§9.6); lost-key recovery rehearsal; restore into a scratch DB with decryption verified in a production context |
| 6.7 | Documentation | Runbook, threat model, API examples, deployment guide, troubleshooting (sleeping instances, stale config, cooldown behavior) |
| 6.8 | Dogfood protocol | Use daily for 1–2 weeks; keep a log of every failure, slow request, annoyance, and missing feature with date and request ID |
| 6.9 | Backlog ranking | Rank backlog items from the dogfood log using the evidence gate (R-21) |
| 6.10 | Release | Complete the production readiness checklist (§9.3), then tag `v1.0.0` |

**Deliverables:** measurement report, tested runbook, ranked backlog, release tag.

**Exit checklist**

- [ ] NFR targets met or consciously revised with evidence
- [ ] Benchmark report published with hardware and runtime conditions; every target passed or revised with recorded evidence
- [ ] Production readiness checklist (§9.3) complete; rollback and rotation procedures rehearsed
- [ ] Restore and both rotation procedures tested
- [ ] Warm and cold outage drills passed
- [ ] No secrets found in repo or logs
- [ ] Backlog ranked from real use

---

### Phase 7 — Evidence-gated backlog

Add an item only when the trigger below is observed in the dogfood log or a failing acceptance test. Each item needs contract tests and must not regress streaming.

| Backlog item | Trigger to build it |
|---|---|
| Daily rollups and charts | Overview or Usage summary queries exceed about 200 ms or retention volume grows |
| Custom provider endpoints | A needed provider is missing and cannot be added as a preset (with all §6.8 defenses and tests) |
| Embeddings | A concrete client needs `/v1/embeddings` |
| Tool-call normalization | A target provider's tool-call format differs from OpenAI's and a real client needs it |
| Vision | A real client sends images and a provider supports them |
| Native adapters (Anthropic, Gemini) | A needed model is not reachable through an OpenAI-compatible endpoint |
| Round-robin / health-aware routing | Priority-first plus cooldown demonstrably overloads one account |
| Full circuit breaker | Cooldowns cause visible flapping |
| Responses / Messages API | A real client requires it |
| TOTP for admin | Dashboard exposure or risk grows |
| Export/import UI | Rebuilding config by hand becomes painful |
| Prometheus metrics | Log-based debugging becomes inadequate |
| Multi-instance support | A single instance is insufficient; first move cooldowns, rate limits, and key invalidation to shared storage |
| Quota/reset metadata | A provider exposes reliable quota information |

---

## 9. Deployment and operations

Verify each platform-specific item below against the current Render and Neon documentation before relying on it; plans and features change.

### 9.1 Environments

| | Local development | Production |
|---|---|---|
| Purpose | Build and test | Real use |
| Database | Dev Neon project (or local Postgres) | Separate Neon production project |
| Upstream | `fake-upstream`; real providers only with dev keys | Real provider credentials |
| Secrets | Untracked `.env.development` | Render environment variables plus password manager |
| `APP_ENV` / key marker | `dev` / `gw_dev_…` | `prod` / `gw_prod_…` |
| How code arrives | `npm run dev` | Render deploys `main` after CI passes |

An optional staging service (second Render service plus a Neon branch) is not part of the MVP; add it only if you want pre-release rehearsal and accept the cost.

### 9.2 Deployment design

| Item | Decision |
|---|---|
| Service | One Render web service (Node 22) serving the API and the built UI |
| Region | Render and Neon in the same cloud region, as close to you as possible |
| Build command | `npm ci && npm run build` (builds shared, web, then api) |
| Start command | `node apps/api/dist/index.js` (no migrations here, ever) |
| Node version | Pin with `engines` and `NODE_VERSION` |
| Health check path | `/health/live` (liveness only). Never point the platform health check at `/health/ready`: during a Neon outage readiness fails and the platform would restart the service in a loop, throwing away the warm snapshot |
| Auto-deploy | From `main` only after CI passes (use the "after CI checks pass" option if your plan has it; otherwise let CI trigger a deploy hook after success) |
| Migrations | A separate step using `DATABASE_URL_DIRECT`. Preferred: Render's pre-deploy command running `npm run migrate` (confirm it exists on your plan). Fallback: a GitHub Actions `migrate-prod` job in a protected `production` environment with required manual approval, holding the direct URL as an environment secret and running before the deploy hook |
| Database roles | Owner role for migrations only; DML-only runtime role for the service |
| Domain and TLS | Custom domain with managed TLS; HTTP redirects to HTTPS; HSTS |
| Instance type | Free is acceptable for trial; plan for always-on paid hosting for daily use (decide from Phase 6 measurements) |
| Logs | Platform log stream at level `info`; confirm redaction before relying on it |
| UI hosting | Same service. Vercel is optional later, via rewrites for `/api/*` and `/v1/*` so the browser still sees one origin |

### 9.3 First production deployment (production readiness checklist)

- [ ] **1. Access.** Enable two-factor authentication on GitHub, Render, and Neon. Store recovery codes in the password manager.
- [ ] **2. Generate secrets** directly into the password manager, not into files:
  ```
  openssl rand -base64 32        # ENC_KEYS value for v1
  openssl rand -base64 48        # SESSION_SECRET
  npm run hash-admin-password    # prompts for the password, prints an Argon2id hash
  ```
  Make an offline backup of the encryption key in a second location **before first use**.
- [ ] **3. Neon production project.** Create it in the chosen region, create the migration (owner) and runtime (DML-only) roles, and note the pooled and direct connection strings.
- [ ] **4. Render service.** Connect the repository and `main` branch; set the build command, start command, Node version, health check path (`/health/live`), region, and instance type.
- [ ] **5. Environment variables** (mark secrets as secret): `APP_ENV=prod`, `NODE_ENV=production`, `NODE_VERSION`, `PUBLIC_ORIGIN`, `DATABASE_URL` (pooled, runtime role), `ENC_KEYS`, `ENC_CURRENT_VERSION`, `SESSION_SECRET`, `ADMIN_PASSWORD_HASH`, `MAX_UPSTREAM_CONCURRENCY`, `USAGE_RETENTION_DAYS`. Keep `DATABASE_URL_DIRECT` only in the migration context where possible.
- [ ] **6. Run migrations** with the chosen mechanism; verify tables, the migration history, and that the runtime role cannot run DDL.
- [ ] **7. First deploy.** Expect `/health/live` to pass and `/health/ready` to report not-ready with `bootstrap_required`.
- [ ] **8. Bootstrap** in a production context (§6.16): record the environment, create the first gateway key (shown once; store it in the password manager), and add the first provider credential through the stdin prompt. The service becomes ready within the 60 s refresh or after a restart.
- [ ] **9. Verify.** `curl` the health endpoints; run `npm run smoke -- https://<host> <gw_prod_key>` (model list, non-streaming, streaming); check response headers (`curl -I`) for HTTPS and security headers; search the logs for key fragments to confirm redaction; once Phase 5 exists, confirm login and cookie flags.
- [ ] **10. Domain and TLS.** Attach the custom domain, confirm the certificate, test the HTTP-to-HTTPS redirect.
- [ ] **11. Backups.** Confirm Neon's current history retention for your plan; schedule an encrypted `pg_dump` to storage you control; run a restore drill into a scratch database.
- [ ] **12. Alerting (optional).** An external check on `/health/live` for alerts only. The gateway must not depend on it to wake the service.
- [ ] **13. Record in the runbook:** URLs, region, plan, role names, where each secret lives (never the values), who has access, and the rollback steps.
- [ ] **14. Tag the release.**

### 9.4 Routine deployment procedure

1. Branch, open a pull request, and wait for CI (lint, typecheck, tests, contract tests, build, audit, secret scan, cycle check).
2. Merge to `main`.
3. If the change has a migration, it runs first (with approval in the CI fallback). Migrations must be backward compatible with the code that is still running (expand first); destructive changes ship in a later release, after the new code is live and stable.
4. Render builds and starts the new instance, the `/health/live` check passes, traffic switches, and the old instance stops. Old and new instances briefly overlap, so avoid admin changes (especially key revocation) during a deploy, and expect in-flight streams on the old instance to be cut after the 25 s drain.
5. Run `npm run smoke` against production and check the logs for errors and for `config_stale`.
6. Update the changelog and tag the release.

### 9.5 Rollback and emergency procedures

| Situation | Action |
|---|---|
| Bad code deploy | Roll back to the previous deploy in Render, or revert the commit and redeploy. Because migrations are expand-only, the previous code still works |
| Bad migration | Never edit an applied migration. Ship a corrective forward migration; for data damage, restore a backup into a scratch database and recover the affected tables |
| Leaked gateway key | Revoke it (in-flight requests abort), issue a new key, review the usage log for abuse |
| Leaked provider credential | Disable the account, rotate the credential at the provider, update it in the dashboard |
| Leaked admin password or session secret | Change `ADMIN_PASSWORD_HASH`; rotate `SESSION_SECRET` (logs everyone out) |
| Leaked encryption key | Add a new key version, re-encrypt (§9.6), remove the old version, and rotate all provider credentials at the providers |
| Lost encryption key | Stored provider credentials are unrecoverable; re-enter them all |
| Neon outage | A warm instance keeps serving; do not restart the service. A cold start cannot serve until the database returns |
| Provider outage | Cooldowns and fallback handle it; disable the account if it persists |
| Runaway usage or abuse | Revoke the key; lower `MAX_UPSTREAM_CONCURRENCY` |
| Service unhealthy after a deploy | Roll back first, diagnose second |

### 9.6 Rotation procedures

- **Encryption key:** (1) generate v2, add it to `ENC_KEYS`, keep `ENC_CURRENT_VERSION=v1`, deploy; (2) set `ENC_CURRENT_VERSION=v2`, deploy; (3) run `npm run reencrypt` in a production context (verifies decrypt and re-encrypt per row, in batched transactions); (4) verify no rows remain on v1; (5) remove v1 only after any backups containing v1-encrypted data are outside your retention window; (6) update the offline backup.
- **Session secret:** change and deploy; all admin sessions end.
- **Gateway keys:** create the new key, update clients, then let the old key expire after its grace period or revoke it.
- **Provider credentials:** update in the dashboard, then run test-connection.
- **Admin password:** generate a new hash, update the environment variable, deploy.
- Rehearse rotations quarterly.

### 9.7 Ongoing operations

- **Weekly:** review error and cooldown rates, any `config_stale` incidents, and backup success.
- **Monthly:** dependency updates (respecting the 14-day rule), `npm audit`, and a look through the audit log.
- **After any provider change:** re-verify its capabilities and parameter support.
- **Quarterly:** restore drill, rotation rehearsal, and a review of the hosting plan against observed latency and cost (Neon compute hours and the Render plan).

### 9.8 Free tier or always-on

Run on free tiers for the trial. Move the gateway to an always-on instance if cold starts or client timeouts become a daily annoyance in the Phase 6 dogfood log. Either way, the gateway must stay functional without wake-up pings. A cold start while Neon is down cannot serve requests; an always-on instance reduces how often cold starts happen but does not remove this limitation.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| Free-tier sleep and cold starts (Render and Neon stack) | Measure and document; in-memory snapshot decouples warm requests from Neon; budget for always-on Render for daily use |
| Free-provider instability and changing model IDs | Cooldowns, fallback, manual model editing, honest status, no availability promises |
| Provider terms for multi-account use | Review per provider; keep it optional |
| Streaming incompatibilities between providers | OpenAI-compatible presets with quirk flags, fake-upstream tests, real-client tests |
| Credential loss (encryption key) | Versioned keyring, offline backup, tested rotation and recovery runbook |
| Stale in-memory config | Atomic snapshot swap after writes, version-based refresh, stale banner, last-known-good |
| Single-instance limits | Documented; shared storage required before a second instance |
| SSRF through provider URLs | Predefined presets only; custom endpoints deferred until fully defended |
| Neon connection exhaustion or compute burn | Small pool, pooled URL, batched writes, no per-probe queries |
| Retry storms | Attempt budget, deadline, jitter, concurrency cap, fast `429` instead of queues |
| Duplicate upstream work from fallback | Documented; bounded attempts; opt-in `no_retry` |
| Revoked key still usable | Single key map in the snapshot; immediate in-process patch; tests live and after restart |
| Render restart while Neon is down | Stay not-ready, retry with backoff, never use defaults; documented and tested |
| UI clients send fields the gateway rejects | Field-class contract, `unknown_fields` setting, fixtures from real client traffic, Phase 3 UI-client test |
| Dev and production secrets mixed up | Separate projects and keys, `APP_ENV` guard, key env markers, production-context bootstrap, rule R-28 |
| SDK auto-retries multiply gateway retries | Documented client settings, `Retry-After`, tests with default and zero retries |
| Performance targets unattainable on the chosen plan | §6.15 benchmark spec on the real plan; revise targets only with recorded evidence |
| Key change during a deploy overlap | Avoid admin changes during deploys; 60 s worst-case staleness documented |
| Scope creep | Evidence gate (R-21); backlog table with triggers |

---

## 11. MVP definition of done

The MVP is complete when:

- One admin can securely manage provider accounts over HTTPS at a single public URL.
- At least two providers work through one API using the official OpenAI SDK and one UI client.
- Explicit model selection and at least one combo work, including streaming and ordered fallback (including slow-first-event fallback).
- Inference continues during a short Neon outage once the instance is warm; a cold start during an outage stays not-ready and recovers on its own.
- Configuration persists across redeploys; backup restore and encryption-key recovery have been tested.
- Gateway keys can be created, rotated, and revoked; revocation is immediate and survives restart; admin routes are protected; secrets never appear in responses or logs; prompts and completions are not stored.
- Performance targets are validated by the §6.15 benchmark specification on the intended plan (not assumed), or revised with recorded evidence, and critical tests pass in CI.
- The API contract is documented and enforced by contract tests, and the official SDK and one UI client pass the compatibility matrix.
- Development and production secrets are fully separate and the environment guard is active; the production readiness checklist (§9.3) is complete.
- The gateway has been used daily for at least one week with a written, ranked backlog.

---

## 12. Requirements-to-phase traceability

| Requirement group | Phases |
|---|---|
| FR-1 Authentication and access | 2 (keys), 3 (inference auth), 4 (scopes), 5 (admin auth) |
| FR-2 Provider accounts | 2 (storage, encryption), 3–4 (presets), 5 (CRUD and test) |
| FR-3 Model catalog | 4 (catalog, capabilities), 5 (UI, refresh) |
| FR-4 Inference API | 3, extended in 4 |
| FR-5 Model-name resolution | 3 (not found), 4 (full rules) |
| FR-6 Combos and routing | 4 (engine), 5 (editor) |
| FR-7 Reliability behavior | 3 (timeouts, cap, streaming), 4 (retries, cooldowns), 5 (usage safety) |
| FR-8 Usage and observability | 1 and 3 (logs), 5 (persistence, queries, retention) |
| FR-9 Dashboard | 5 |
| FR-10 Configuration and persistence | 1–2 |
| FR-11 Operations | 1 (health, shutdown), 2 (restore), 6 (drills, runbook) |
| NFR performance and resilience | Built in 3–5, verified in 6 |
| NFR security | Built in 1–5, reviewed in 6 |
| NFR maintainability and operability | 1 onward, runbook in 6 |
| API contract and compatibility (§6.14) | 3 (defined and tested), 6 (re-verified) |
| Environments, secrets separation, deployment (§6.16, §9) | 1 (environment files, first deploy), 2 (guard, bootstrap, migrations), 6 (production readiness, rotation drills) |
| Benchmarks (§6.15) | 6 |

---

## 13. Appendix

### A. Stable error codes

| Code | HTTP | Meaning |
|---|---|---|
| `invalid_request` | 400 | Validation failed or unsupported field |
| `unsupported_capability` | 400 | Model or combo lacks a required capability |
| `unsupported_parameter` | 400 | A requested parameter is unsupported by every eligible candidate |
| `context_length_exceeded` | 400 | Upstream reported the prompt exceeds the model's context; no fallback in the MVP |
| `ambiguous_model` | 400 | Bare model ID matches more than one model |
| `invalid_api_key` | 401 | Missing, malformed, or unknown gateway key |
| `key_revoked` | 401 | Gateway key was revoked |
| `key_expired` | 401 | Gateway key passed its `expires_at` |
| `forbidden_model` | 403 | Key scope does not allow this model or combo |
| `model_not_found` | 404 | Unknown model or combo |
| `unsupported_endpoint` | 404 | The path is not implemented |
| `request_too_large` | 413 | Body exceeds the size limit |
| `rate_limited` | 429 | Per-key rate limit exceeded |
| `overloaded` | 429 | Concurrency cap reached; includes `Retry-After` |
| `all_candidates_failed` | 502 | Every eligible candidate failed before commit; includes attempt summary |
| `all_candidates_rate_limited` | 429 | Every candidate was rate limited; includes `Retry-After` |
| `config_unavailable` | 503 | Configuration snapshot not loaded yet; includes `Retry-After` |
| `deadline_exceeded` | 504 | Global deadline reached before commit |
| `upstream_stream_error` | SSE event | Failure after commit; followed by `[DONE]` |

### B. Repository layout

```
/
├─ apps/
│  ├─ api/
│  │  └─ src/
│  │     ├─ routes/{v1,admin,health}/
│  │     ├─ middleware/
│  │     ├─ services/{snapshot,router,credentials,keys,usage}/
│  │     ├─ providers/{presets.ts,openai-compat.ts,types.ts}
│  │     ├─ db/{schema,repos,migrations}/
│  │     ├─ config/
│  │     ├─ observability/
│  │     └─ index.ts
│  └─ web/
│     └─ src/{pages,components,api,hooks,routes}/
├─ packages/
│  └─ shared/            # Zod schemas, types, error codes
├─ tools/
│  ├─ fake-upstream/     # failure-injection provider for tests
│  └─ bench/              # load and SSE benchmark client
├─ scripts/              # bootstrap, seed:dev, smoke, hash-admin-password, reencrypt, backup
├─ tests/contract/       # golden request/response fixtures for the API contract
├─ docs/
│  ├─ adr/
│  ├─ runbook.md
│  ├─ threat-model.md
│  ├─ api-contract.md
│  └─ benchmarks.md
└─ .github/workflows/
```
