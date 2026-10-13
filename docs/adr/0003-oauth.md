# ADR 0003: Official OAuth 2.0 PKCE and RFC 8628 Device Authorization

## Status

Accepted

## Context

In Manifold v1.0.0, provider credentials were strictly static API keys (`api_key`) and cloud credentials, encrypted at rest via AES-256-GCM. However, several modern AI providers and developers favor OAuth 2.0 authorization code flows with PKCE (Proof Key for Code Exchange) or RFC 8628 OAuth 2.0 Device Authorization grants.

Earlier drafts considered generic token scraping or reusing IDE subscription tokens (Tier X: client-token reuse, IDE keychain sniffing, session cookie extraction). These approaches carry severe legal, security, and stability risks (violating terms of service, unpredictable session invalidation, and reverse-engineering proprietary endpoints).

Furthermore, OAuth introduces dynamic token lifecycles (access tokens expiring every 30–60 minutes, refresh token rotation), which could compromise Manifold's core architectural invariant: **Zero database I/O and zero async token refresh on the inference request hot path (Rule R-1, R-47, R-66)**.

## Decision

We formally implement official OAuth connections across two permitted tiers, while explicitly banning unofficial client-token reuse:

### 1. Provider Tiers & Eligibility Gate (§2, §3, Rule R-56)
- **Tier O (Official OAuth PKCE):** Supported. Provider officially documents OAuth 2.0 authorization-code flow with PKCE for third-party API access and permits registering custom client IDs with exact redirect URIs (`PUBLIC_ORIGIN/dashboard/oauth/callback`).
- **Tier D (Documented Device Authorization):** Supported. Provider officially documents RFC 8628 device flow for third-party API access.
- **Tier X (Client-Token Reuse):** **EXCLUDED / REJECTED.** Manifold does not support scraping proprietary tokens, stealing IDE extension client IDs, or intercepting browser session cookies. Every provider must satisfy the G-1 to G-9 eligibility gate before being added.

### 2. Architectural Components & Invariants
1. **Zero Database I/O on Request Path (Rule R-1, R-66):**
   - Inference requests never initiate synchronous token exchange, refresh, or DB queries.
   - If an access token is expired or returns a 401 Unauthorized upstream, `AttemptRunner` marks the attempt as an auth failure, fires a non-blocking background refresh task via `OAuthRefresher`, and immediately proceeds to downstream fallback candidates in the combo chain.

2. **Snapshot Secret Separation (Rule R-60):**
   - The in-memory `ConfigSnapshot` contains *only* the transient `access_token` and its `expires_at` timestamp.
   - The long-lived `refresh_token` and client secrets are **never** loaded into `ConfigSnapshot`. They reside solely in encrypted PostgreSQL rows (`provider_accounts.encrypted_credentials`) and are decrypted exclusively inside the isolated background refresher worker.

3. **Background Refresher & Concurrency Control (Rule R-59, §5.7):**
   - `OAuthRefresher` executes periodic background scans (default 30s interval with jitter) and proactive refresh-ahead (refreshing when `now() + OAUTH_REFRESH_LEAD_SECONDS >= expiresAt`).
   - Concurrency is managed via process-level single-flight promise deduplication per account.
   - Database writes use optimistic concurrency control via Compare-And-Swap (CAS) on `cred_rev` (`UPDATE provider_accounts SET encrypted_credentials = ..., cred_rev = cred_rev + 1 WHERE id = $id AND cred_rev = $expectedRev`). Stale writes due to race conditions or restarts are safely rejected.
   - Unrecoverable refresh failures (`invalid_grant`) transition the account to `needs_reauth`, removing it from routing without throwing errors on the hot path.

4. **Ephemeral State & Verifier Security (Rule R-58, Rule R-62):**
   - Device codes reside strictly in memory (`DevicePollerRegistry`) and are never written to disk or the database. Any pending device flows are automatically marked `aborted` on server reboot.
   - PKCE `code_verifier` strings are encrypted at rest using AES-256-GCM with the unique `flow_id` as Additional Authenticated Data (AAD) and deleted immediately upon flow completion or expiration.
   - State parameters are 128-bit cryptographically secure random values stored only as SHA-256 hashes (`state_hash`) and compared in constant time.
   - Flows are bounded to a maximum of 3 pending flows globally and 1 per preset per admin session, with a 10-minute TTL.

5. **Reconnection & Subject Binding (Rule R-65):**
   - Reconnecting an existing account preserves the account ID, assigned priority, combo memberships, and models.
   - The new authorization must yield the exact same provider identity hash (`oauth_subject_hash`), verified via SHA-256. Mismatched accounts are rejected with HTTP 409 Conflict to prevent accidental account hijacking.

6. **Redaction & Leak Prevention (Rule R-58, R-64):**
   - Pino logger redaction scrub paths encompass `access_token`, `refresh_token`, `code`, `code_verifier`, `device_code`, `client_secret`, and `user_code`.
   - Admin API endpoints (`/api/admin/oauth/*`) never return raw tokens, codes, or verifiers.
   - Frontend dialog uses a bounded 5-second polling exception (Rule R-63) solely while the connect modal is open; general dashboard polling remains at 30 seconds.

7. **Feature Gating (Rule R-67):**
   - The entire subsystem is gated behind `ENABLE_OAUTH_PROVIDERS=false` by default.

## Consequences

- Zero performance degradation on hot-path inference requests.
- Full compliance with OAuth 2.0 PKCE and RFC 8628 standards.
- Token refresh races are rendered impossible through persist-first CAS ordering.
- Memory snapshot security is fortified by keeping refresh tokens strictly off the heap.
