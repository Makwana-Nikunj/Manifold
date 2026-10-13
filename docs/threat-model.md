# Personal AI Gateway — Comprehensive Threat Model

## 1. System Overview & Scope

Manifold is a self-hosted single-tenant AI Gateway exposing OpenAI-compatible endpoints to trusted personal clients (Cursor, Open WebUI, personal scripts, SDKs) while proxying to upstream LLM providers (OpenAI, Anthropic, Gemini, Groq, OpenRouter).

The system consists of:

1. Fastify 5 + Node.js 22 server serving `/v1/*` proxy routes and `/api/admin/*` management routes.
2. React admin dashboard served statically with strict Content Security Policy (CSP).
3. Neon Serverless PostgreSQL storing provider credentials, models, combos, gateway keys, and usage events.

---

## 2. Protected Assets & Classification

| Asset                               | Sensitivity        | Protection Mechanisms                                                                                                                                            |
| ----------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Provider API Keys & Credentials** | **Critical**       | AES-256-GCM encryption at rest with AAD; in-memory `Secret` wrapper redacting in logs, errors, and stringification; never returned to dashboard or clients.      |
| **Gateway Client API Keys**         | **High**           | Stored as SHA-256 hex hashes at rest; raw keys generated once (`gw_<env>_<id>_<secret>`); immediate revocation in memory & in-flight abortion.                   |
| **Admin Password & Sessions**       | **High**           | Password hashed with Argon2id; stateless HMAC-SHA256 session token stored in `HttpOnly; Secure; SameSite=Strict` cookie; progressive lockout on failed attempts. |
| **Prompts & Completions**           | **High (Privacy)** | Streamed through memory buffers without persisting text to disk or database. Only metadata (latency, status, tokens) is logged to `usage_events`.                |
| **Database Connection Strings**     | **Critical**       | Stored exclusively in server environment variables; pooled URL for runtime DML, direct URL restricted to migrations.                                             |

---

## 3. Threat Matrix & Mitigations

### 3.1 Credential Compromise & Leakage (Rule R-6)

- **Threat:** Leaking plaintext provider keys via application logs, error traces, API responses, or frontend bundles.
- **Mitigation:**
  - All credentials decrypted in memory are wrapped in `Secret` class, which overrides `toString()`, `toJSON()`, and `[util.inspect.custom]` to return `[REDACTED]`.
  - Pino logger configured with automatic redaction paths (`*.secret`, `*.apiKey`, `headers.authorization`, `headers["x-api-key"]`).
  - Admin API endpoints (`/api/admin/providers`) never include credential fields in response payloads.
  - No secrets in `VITE_*` environment variables; frontend bundle contains zero API keys.

### 3.2 Compromised Gateway Key & Immediate Revocation (Rule R-7, Task 2.9)

- **Threat:** A client key is committed to GitHub or intercepted.
- **Mitigation:**
  - Gateway keys contain explicit environment markers (`gw_dev_...` vs `gw_prod_...`) enforced by middleware.
  - Keys can be restricted to specific combos or models via `KeyScope` (`allowedCombos`, `allowedModels`).
  - Immediate revocation: when a key is revoked, the in-memory map is patched immediately and `InFlightRegistry.abortAll(keyId)` aborts any active requests within 1 second.
  - A double-check inside `register()` prevents race conditions where a request might start right as revocation occurs.

### 3.3 Administrative Access & Brute-Force Attacks (§6.10, §6.12)

- **Threat:** Automated credential stuffing or brute-forcing the admin login.
- **Mitigation:**
  - Password verification uses Argon2id with memory-hard parameters.
  - **Progressive Lockout:** 5 consecutive failed login attempts trigger an immediate 30-second IP lockout, doubling on subsequent failures up to 15 minutes. Responses include `Retry-After`.
  - Admin session cookie is `HttpOnly`, `Secure` (in prod), `SameSite=Strict`, with 7-day expiration.

### 3.4 Cross-Site Request Forgery (CSRF) & Clickjacking

- **Threat:** Malicious web pages triggering unauthorized configuration changes on a logged-in admin session.
- **Mitigation:**
  - SameSite=Strict cookies prevent cookie attachment on cross-origin requests.
  - PreHandler hook `verifyAdminOrigin` verifies the `Origin` header against `PUBLIC_ORIGIN` on all state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`).
  - Content Security Policy (CSP) sets `frame-ancestors: 'none'`, preventing clickjacking and iframe embedding.

### 3.5 Server-Side Request Forgery (SSRF) (§6.8)

- **Threat:** An attacker configures a provider pointing to internal metadata services (`http://169.254.169.254` or `http://localhost`).
- **Mitigation:**
  - Provider accounts can only be created from predefined presets (`openai`, `openrouter`, `groq`, `deepseek`, `fake-upstream`). Arbitrary base URLs are rejected in MVP.
  - Undici HTTP client configured with `redirect: 'error'` to prevent redirect-based SSRF.

### 3.6 Denial of Service & Upstream Cost Spikes

- **Threat:** Runaway client loops or flooding exhausting provider budget or gateway memory.
- **Mitigation:**
  - Strict concurrency limiter (`MAX_UPSTREAM_CONCURRENCY=32`) returns instant 429 when saturated.
  - Layered timeouts: per-attempt timeout, TTFT first-token timeout, and global deadline budget.
  - Preamble overflow guard: aborts stream attempts that send more than 8 non-meaningful SSE events or 16 KB without content tokens, preventing hangs.
  - Bounded memory usage: in-memory `UsageBuffer` caps at 5,000 items with a drop-oldest ring buffer; responses are streamed, never buffered in full.

### 3.7 Database Severance & Outage Defense (Rule R-2, Design Principle 2)

- **Threat:** Neon database scales down or goes offline, causing inference downtime.
- **Mitigation:**
  - Inference hot path reads exclusively from in-memory `ConfigSnapshot`.
  - Database outages do NOT prevent warm gateways from proxying inference completions.
  - Readiness check (`/health/ready`) reports DB status for monitoring without triggering platform restart loops.

### 3.8 OAuth 2.0 PKCE & RFC 8628 Threat Matrix (§7, §12)

| Threat | Vulnerability Point | Gateway Mitigation & Invariant |
|---|---|---|
| **CSRF in Connect / Callback** | Malicious site triggers authorization return or starts flow | 128-bit cryptographically secure `state`, verified against session binding. PreHandler hook verifies `Origin` header against `PUBLIC_ORIGIN`. Single-use atomic consumption prevents reuse. |
| **PKCE Verifier Interception** | Interception of client verifier via memory or logs | Verifiers stored in ephemeral `FlowStore` encrypted with AES-256-GCM using `flow_id` as AAD. Verifier is never saved to database and is cleared immediately upon token exchange. |
| **Device Code Leakage** | Long-lived RFC 8628 device codes persisted or leaked | `device_code` exists **in memory only** (Rule R-58). Only non-sensitive user codes and verification URLs are visible to admin clients. Background `DevicePollerRegistry` enforces single-flight polling. |
| **Refresh Token Leakage in Inference** | Accidental memory dump or log exposure of refresh tokens | **Token Segregation (Rule R-60):** Stored encrypted in PostgreSQL, but **NEVER** loaded into `ConfigSnapshot`. Inference hot path holds only decrypted access tokens and expiration timestamps. |
| **Reconnect Account Hijacking** | Admin reconnects an account but logs into an unauthorized or different upstream account | **Subject Verification (Rule R-65):** Gateway extracts upstream subject, hashes with SHA-256 (`oauth_subject_hash`), and rejects reconnects that do not match existing hash (`409 oauth_account_mismatch`). |
| **CAS Race / Stale Overwrite** | Concurrent refresh overwriting newer credentials | **Compare-And-Swap (Rule R-59):** Writes require `WHERE cred_rev = expectedRev`. Discards stale updates if a newer credential revision exists. |
| **Terms of Service Violation** | Unauthorized proxying through harness-prohibited providers | **Terms Gating (Rule R-68):** `terms_blocked` presets fail startup validation and return `404 oauth_disabled` at runtime. |

