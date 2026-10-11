# Personal AI Gateway — Operations Runbook

## Overview

This runbook describes operational procedures, key rotations, emergency procedures, backup/recovery, and troubleshooting for the Manifold AI Gateway.

## Architecture

- **Single Service:** Node 22 + Fastify running on Render web service.
- **Single Database:** Neon PostgreSQL (pooled URL for runtime, direct URL for migrations).
- **In-Memory Cache:** `ConfigSnapshot` loaded at startup and refreshed periodically. Database outages do not disrupt inference requests for existing keys and routes.

## Deployment & Verification

- Health check: `GET /health/live` (process liveness).
- Readiness check: `GET /health/ready` (valid config snapshot loaded, recent DB connectivity).
- Platform health check on Render MUST point to `/health/live`, NEVER `/health/ready` (to prevent restart loops if Neon is suspended or briefly unreachable).

## Emergency Procedures

### 1. Key Revocation (Immediate)

When a gateway key is compromised:

1. Revoke the key via admin API / CLI / dashboard.
2. The running gateway process marks the key revoked in-memory immediately and aborts in-flight requests matching the key within 1 second (`InFlightRegistry.abortAll()`).
3. The database record is marked `revoked_at`.
4. Subsequent requests using the key are rejected with HTTP 401 `key_revoked`.

### 2. Encryption Key Rotation

When rotating credential encryption keys (`ENC_KEYS`):

1. Generate a new key version: `openssl rand -base64 32`.
2. Add the new key version to `ENC_KEYS` JSON without removing the old key:
   `ENC_KEYS='{"v1":"...", "v2":"..."}'`
3. Set `ENC_CURRENT_VERSION=v2`.
4. Deploy the updated environment variable. New credentials will be encrypted using `v2`, while old credentials can still be decrypted using `v1`.
5. Run the credential re-encryption migration script to migrate existing credentials to `v2`.
6. Once all credentials use `v2`, remove `v1` from `ENC_KEYS`.

### 3. Database Outage / Neon Cold Start

- The gateway continues serving traffic using its last-known-good in-memory `ConfigSnapshot`.
- `config_stale: true` will be reflected in `/health/ready`.
- Neon compute resume typically completes within 1–3 seconds.
- Once connectivity is restored, the gateway updates the snapshot automatically.

### 4. Database Backup & Disaster Recovery (§8.2 Task 2.13)

- **Neon Point-in-Time Retention:**
  - Neon retains WAL history and point-in-time snapshots for branches (default 6 hours to 30 days depending on plan).
  - To restore to any point in time: create a new branch from a past timestamp via the Neon console or CLI.
- **Offsite Encrypted Backups:**
  - Regular automated backup command:
    ```bash
    pg_dump -Fc "$DATABASE_URL_DIRECT" | gpg -c > backup-$(date +%Y%m%d).dump.gpg
    ```
- **Restore Verification Procedure:**
  1. Restore the dump into a separate scratch branch/database:
     ```bash
     pg_restore -d "$SCRATCH_DB_URL" < backup.dump
     ```
  2. Verify schema: all 8 core tables exist (`provider_accounts`, `models`, `combos`, `combo_candidates`, `api_keys`, `usage_events`, `settings`, `audit_log`).
  3. Verify row counts and check that `settings.config_version` matches the expected pre-backup version.
  4. **Decryption Verification Constraint (Rule R-6 & §6.16):**
     - Verify credential decryption **ONLY** in a production context (e.g. Render one-off container or documented operator session).
     - **NEVER** copy production encryption keys or production database dumps to local developer workstations.

### 5. Encryption Key Loss Recovery Procedure (§8.2 Task 2.14)

- **Key Loss Impact:**
  - Credential encryption uses AES-256-GCM. If the encryption key is lost, stored provider credentials cannot be decrypted.
  - **Gateway Keys are preserved:** Client gateway keys (`api_keys`) are stored as SHA-256 hashes independent of `ENC_KEYS`. Client keys do **NOT** need to be rotated or reissued.
- **Recovery Procedure:**
  1. Generate a new encryption key: `openssl rand -base64 32`.
  2. Set `ENC_KEYS='{"v_new":"..."}'` and `ENC_CURRENT_VERSION="v_new"`.
  3. Re-enter the upstream provider API keys via `npm run bootstrap` or the admin dashboard.
  4. Gateway operations resume with full continuity for all client applications.
