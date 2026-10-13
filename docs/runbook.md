# Personal AI Gateway — Operations Runbook

## 1. Overview & Service Architecture

Manifold is a single-tenant Personal AI Gateway designed for resilience, security, and low-latency proxying across multiple LLM providers.

- **Process Model:** Single Node.js 22 process running Fastify 5 + TypeScript strict on a Render web service.
- **Database:** Neon Serverless PostgreSQL.
  - Pooled connection string (`DATABASE_URL`) used for all runtime queries.
  - Direct connection string (`DATABASE_URL_DIRECT`) used exclusively for DDL migrations (`npm run migrate`).
- **In-Memory Cache:** `ConfigSnapshot` loaded at startup and refreshed every 60s (or refreshed immediately upon transactional admin mutations).
- **Inference Hot Path:** Completely decoupled from the database. Inference requests NEVER wait for DB I/O (reads hit in-memory snapshot, writes are asynchronously buffered via bounded `UsageBuffer`).

---

## 2. Platform Probes & Health Wiring (§9.2, §9.3)

| Probe Endpoint      | Purpose                                                                             | Platform Wiring                                                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health/live`  | Process liveness only (returns `{ status: "ok" }`).                                 | **Render Health Check Path.** MUST point here.                                                                                                            |
| `GET /health/ready` | Readiness check: valid snapshot loaded + DB connectivity verified within last 120s. | Internal monitoring & dashboard banner. **NEVER point Render health check here** (prevents restart loops during brief Neon scale-to-zero or maintenance). |

---

## 3. Deployment Procedures

### 3.1 First Production Deployment Checklist (§9.3)

1. **Access Security:** Enable 2FA on GitHub, Render, and Neon. Store recovery codes in password manager.
2. **Generate Production Secrets:**
   ```bash
   openssl rand -base64 32        # ENC_KEYS value for v1
   openssl rand -base64 48        # SESSION_SECRET
   npm run hash-admin-password    # Prompts for admin password, prints Argon2id hash
   ```
   Save an offline backup of the encryption key in a secure second location.
3. **Neon Production Database:**
   - Create Neon project in the target region (co-located with Render service).
   - Record pooled (`DATABASE_URL`) and direct (`DATABASE_URL_DIRECT`) URLs.
4. **Render Web Service Setup:**
   - Environment: Node 22 (`engines.node: ">=22.0.0"`).
   - Build Command: `npm ci && npm run build`
   - Start Command: `node apps/api/dist/index.js` (Never run migrations in start command).
   - Health Check Path: `/health/live`
5. **Environment Variables:**
   - `APP_ENV=prod`
   - `NODE_ENV=production`
   - `PUBLIC_ORIGIN=https://<your-custom-domain>`
   - `DATABASE_URL=<neon_pooled_url>`
   - `DATABASE_URL_DIRECT=<neon_direct_url>`
   - `ENC_KEYS={"v1":"<base64_32_bytes>"}`
   - `ENC_CURRENT_VERSION=v1`
   - `SESSION_SECRET=<random_secret>`
   - `ADMIN_PASSWORD_HASH=<argon2id_hash>`
   - `MAX_UPSTREAM_CONCURRENCY=32`
   - `USAGE_RETENTION_DAYS=30`
6. **Execute Migrations:** Run `npm run migrate` using pre-deploy hook or secure CI job.
7. **Production Bootstrap:**
   - Run `npm run bootstrap` in a production context (Render one-off shell or operator session).
   - Enter provider API keys via stdin prompt (never flags, files, or shell history).
   - Securely save the generated initial gateway key `gw_prod_<id>_<secret>`.
8. **Verification:** Run `npm run smoke -- https://<host> <gw_prod_key>` to verify health, models, non-streaming, and streaming completions.

### 3.2 Routine Deployment Procedure (§9.4)

1. Open PR against `main`. All CI checks must pass (lint, typecheck, test, build, audit, cycle-check).
2. If migrations exist, ensure they are backward-compatible (expand first, contract in later release).
3. Merge to `main`. Render builds and starts the new instance.
4. Render waits for `/health/live` to pass before switching traffic and draining old instance (25s graceful drain).
5. Run `npm run smoke` against production.

---

## 4. Emergency & Rollback Procedures (§9.5)

| Situation                                  | Immediate Action                                                                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bad code deploy**                        | Roll back to previous deploy in Render console. Expand-only DB schema ensures previous version works immediately.                                                 |
| **Bad migration**                          | Never edit an applied migration. Ship a corrective forward migration. Restore corrupted data from scratch DB if needed.                                           |
| **Leaked Gateway Key**                     | Call `POST /api/admin/keys/:id/revoke` (or revoke via dashboard). Key is invalidated immediately in memory and in-flight requests abort within 1s. Issue new key. |
| **Leaked Provider Credential**             | Disable the account via dashboard, rotate credential at provider, update credentials in dashboard, run test-connection probe.                                     |
| **Leaked Admin Password / Session Secret** | Generate new `ADMIN_PASSWORD_HASH`, rotate `SESSION_SECRET` (instantly terminates all active admin sessions).                                                     |
| **Leaked Encryption Key**                  | Follow Encryption Key Rotation procedure (§5.1) to re-encrypt all accounts to `v2`, then rotate provider credentials upstream.                                    |
| **Lost Encryption Key**                    | Stored provider credentials cannot be decrypted. Re-enter provider credentials via admin dashboard. Gateway keys are unaffected.                                  |
| **Neon Database Outage**                   | **Do NOT restart the service.** Warm instance continues serving inference from in-memory snapshot. Requests are unaffected.                                       |
| **Provider Outage**                        | Automated router cooldowns and candidate fallback handle it seamlessly. Disable provider account if outage is prolonged.                                          |
| **Runaway Client / Abuse**                 | Revoke offending gateway key immediately, or lower `MAX_UPSTREAM_CONCURRENCY`.                                                                                    |

---

## 5. Key Rotation Procedures (§9.6)

### 5.1 Credential Encryption Key Rotation (`ENC_KEYS`)

When upgrading the AES-256-GCM encryption key from `v1` to `v2`:

1. Generate new 32-byte key: `openssl rand -base64 32`.
2. Add `v2` to `ENC_KEYS` JSON while keeping `ENC_CURRENT_VERSION=v1`:
   ```env
   ENC_KEYS={"v1":"<old_key>","v2":"<new_key>"}
   ENC_CURRENT_VERSION=v1
   ```
   Deploy this update.
3. Update `ENC_CURRENT_VERSION=v2` and deploy.
4. Run the re-encryption script in a production context:
   ```bash
   npm run reencrypt
   ```
   The script iterates through all accounts on `v1`, decrypts using `v1`, re-encrypts using `v2`, updates the database in a transaction, and writes audit logs.
5. Verify output shows 0 rows remaining on `v1`.
6. Once any backups containing `v1` data have expired outside the retention window, remove `v1` from `ENC_KEYS`.

### 5.2 Gateway API Key Rotation (with Grace Period)

1. Call `POST /api/admin/keys/:id/rotate` with `gracePeriodSeconds` (default: 86400s / 24 hours).
2. The old key remains valid until `expiresAt = now + gracePeriodSeconds`.
3. The new key is returned once in the response.
4. Update clients to use the new key before the grace period expires.

---

## 6. Backup and Restore Drills (§2.13)

### 6.1 Point-in-Time Restore (Neon)

- Use Neon Console or CLI to branch off from any point in time within the retention window.

### 6.2 Offsite Encrypted Backup

```bash
pg_dump -Fc "$DATABASE_URL_DIRECT" | gpg -c > backup-$(date +%Y%m%d).dump.gpg
```

### 6.3 Restore Verification Drill

1. Decrypt dump into scratch database:
   ```bash
   gpg -d backup.dump.gpg | pg_restore -d "$SCRATCH_DATABASE_URL"
   ```
2. Verify row counts and check `settings.config_version`.
3. **Decryption constraint (Rule R-6 & §6.16):** Decryption must ONLY be verified in a production context, never on local dev machines.

---

## 7. Troubleshooting & Operational FAQ

### Q: Why does the dashboard show "Configuration Stale" or "Database Unreachable"?

- Neon compute may have scaled to zero or experienced transient network disconnect.
- The gateway continues serving inference requests without interruption.
- Once Neon resumes (typically 1–3s), the banner clears automatically.

### Q: Why did a client receive HTTP 429 `rate_limited`?

1. **Concurrency Cap:** The gateway limits concurrent upstream connections to `MAX_UPSTREAM_CONCURRENCY` (default 32). Saturated capacity returns 429 with `Retry-After: 1`.
2. **Provider Cooldown:** If all candidates in a combo are experiencing upstream rate limits, the gateway returns `429 all_candidates_rate_limited` with the soonest `Retry-After`.

### Q: Why did an admin login fail with 429?

- Progressive lockout triggers after 5 consecutive failed login attempts (30s lockout, doubling up to 15 minutes). Wait for the `Retry-After` header interval to expire.

---

## 8. Budget Management & Cost Controls

### 8.1 Budget Enforcement Rules
- **Per-Request Limits (`max_cost_per_request`):** Calculated pre-flight against known pricing (`model.priceInputPerMtok`, `priceOutputPerMtok`). If the theoretical maximum exceeds the limit, the request is blocked before any upstream invocation (`400 request_exceeds_budget`).
- **Windowed Limits (`max_cost_per_window`):** Sliding window (default 3600s, max 30 days) tracks in-memory spent + reserved currency. Saturated window returns `429 budget_exceeded` with `Retry-After` seconds indicating window reset.
- **Unknown Prices (`on_unknown_price`):**
  - `block` (default): Prevents execution if any target in the active path lacks pricing data (`400 unknown_price_blocked`).
  - `allow_and_flag`: Permits execution, logs warning, and flags cost as `unknown` in usage records without fabricating numbers.

### 8.2 Emergency Budget Window Reset
If a combo's windowed budget is exhausted and emergency traffic must be unblocked:
1. Increase `max_cost_per_window` or shorten `window_seconds` via admin dashboard or `PATCH /api/admin/combos/:id`.
2. The in-memory window recalculates remaining capacity on the next request.

---

## 9. Boot Hydration Semantics

### 9.1 Restart Behavior
When the gateway starts or restarts:
1. `hydrateBudgetLedger` executes a single aggregate SQL query over `usage_events` from the last 24 hours:
   ```sql
   SELECT combo_id, SUM(cost_amount) as total_cost, SUM(tokens_in + tokens_out) as total_tokens
   FROM usage_events
   WHERE ts >= NOW() - INTERVAL '24 hours'
   GROUP BY combo_id;
   ```
2. In-memory window states are initialized with these baseline values.
3. **Approximation note:** This hydration is approximate. If in-memory ring buffers dropped events prior to flush, or if a custom window is shorter than 24 hours, the hydrated balance errs on the side of safety by preventing budget amnesia.

---

## 10. Strategy Rollback & Feature Flag

### 10.1 `ENABLE_NEW_STRATEGIES` Kill Switch
All Tier 1 ordering strategies (`weighted`, `round_robin`, `least_in_flight`, `p2c`, `cost_optimized`, `smart`) and Tier 3 multi-call orchestrators (`parallel_compare`, `synthesis`, `pipeline`) are guarded by `ENABLE_NEW_STRATEGIES`:
- **Default:** `false` (in strict v1.0.0 mode).
- **Rollback:** Set `ENABLE_NEW_STRATEGIES=false` in Render environment variables and redeploy.
- **Rollback Behavior:**
  - All existing combos automatically revert to single-candidate `priority` fallback routing.
  - Multi-call run endpoints (`/gateway/v1/combos/:name/run`) return HTTP 503 strategy disabled.
  - Public routes (`/v1/chat/completions`, `/v1/models`) continue functioning with 100% v1.0.0 OpenAI compatibility.

---

## 11. OAuth Operations & Lifecycle Management (§12, Rules R-56 to R-69)

### 11.1 Re-Authentication Procedure (`needs_reauth`)
When an OAuth provider account transitions to `needs_reauth` status (e.g., due to refresh token revocation, expiration, or 5 consecutive refresh failures):
1. **Planner Isolation:** The router excludes the account from candidate pools automatically (no inference failure loops).
2. **Dashboard Indicator:** The account displays an amber `Needs Re-auth` badge with a prominent **Reconnect** button on the provider detail page.
3. **Execution:**
   - Click **Reconnect** (or call `POST /api/admin/accounts/:id/reconnect`).
   - Complete authorization in the browser (PKCE) or enter the user code on the provider's device portal (RFC 8628).
   - **Subject Invariant (Rule R-65):** The reconnect exchange enforces that the returned account subject matches `oauth_subject_hash`. Attempting to log into a different account rejects with HTTP 409 `oauth_account_mismatch`.
   - On success, credentials update in-place with `cred_rev` incremented, preserving account ID, priority, model overrides, and combo associations.

### 11.2 Background Proactive Token Refresh
- **Zero Inference I/O (Rule R-1, R-47, R-66):** The request path never refreshes tokens or touches the database.
- **Refresh Lead Time:** Active accounts with expiring tokens are refreshed in the background `OAUTH_REFRESH_LEAD_SECONDS` (default 300s / 5m) prior to expiration.
- **Single-Flight Concurrency:** The `OAuthRefresher` guarantees exactly one refresh attempt in-flight per account at any time.
- **Compare-And-Swap (CAS, Rule R-59):** Token updates execute with `WHERE cred_rev = expectedRev`. If a newer credential was saved concurrently, the refresh result is safely discarded.
- **Segregation (Rule R-60):** Stored encrypted credentials contain both access and refresh tokens, but only the decrypted `accessToken` enters in-memory `ConfigSnapshot`. Refresh tokens never enter snapshot memory.

### 11.3 Refresh Token Rotation & Crash Window Note
- **Persist-First Invariant:** Upstream rotated refresh tokens are always written to Neon PostgreSQL before updating in-memory cache.
- **Crash Window:** If the gateway process crashes or loses power in the narrow window after the provider has rotated the refresh token but *before* the Postgres transaction commits, the old refresh token in the DB becomes invalidated upstream.
- **Recovery:** On subsequent refresh attempts, the provider returns `invalid_grant`. The refresher catches this, logs a safe warning, sets `status = 'needs_reauth'`, and prompts the administrator to Reconnect via the dashboard.

### 11.4 Feature Flag & Rollback (`ENABLE_OAUTH_PROVIDERS`)
- **Default:** `ENABLE_OAUTH_PROVIDERS=false` (Rule R-67).
- **Rollback:** To disable OAuth providers instantly, set `ENABLE_OAUTH_PROVIDERS=false` in Render environment variables and redeploy.
- **Rollback Effect:**
  - All `/api/admin/oauth/*` endpoints return HTTP 404 `oauth_disabled`.
  - In-memory refresher loop terminates.
  - Active accounts remain safely stored with AES-256-GCM encryption in Postgres.
  - API key connections remain 100% operational.


