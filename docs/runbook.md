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
