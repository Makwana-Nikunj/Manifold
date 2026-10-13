# Provider Dossier: Kiro AI (`kiro`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, AWS SSO/OIDC Provider Reference

---

### 1. Identity
- **Provider ID:** `kiro`
- **Display Name:** Kiro AI
- **Official Docs:** `https://kiro.ai/docs`
- **Base URL:** `https://api.kiro.ai/v1`

### 2. Allowed Use
- **Terms Review:** Configured with official developer authorization and AWS SSO/OIDC client credentials.

### 3. Connection Methods
- **Supported Methods:** `custom_device_code`, `device_code_rfc8628`
- **Selected Method for OAuth:** AWS SSO/OIDC device flow with client registration and token refresh rotation.

### 4. Protocol
- **Device Code Initiation:** `POST https://api.kiro.ai/oauth/device` (or `https://oidc.{region}.amazonaws.com/device_authorization`)
- **Polling Endpoint:** `POST https://api.kiro.ai/oauth/token` (grant_type: `device_code`)
- **Scopes:** `api.read`, `profile`
- **Allowed Hosts:** `api.kiro.ai`, `localhost`, `127.0.0.1`, `*.amazonaws.com`

### 5. Credential Lifecycle
- **Token Type:** Bearer token + Refresh token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Upstream rotates refresh tokens on refresh calls. Refresher persists new credentials first with CAS revision bumping.

### 6. Account Identity
- **Subject:** AWS IAM Identity Center User ID / sub
- **Masking:** Masked email display (`k***o@aws.com`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection (Rule R-65).

### 7. Inference
- **Base URL:** `https://api.kiro.ai/v1`
- **Protocol:** `openai_chat_completions`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE) / normalized EventStream.

### 9. Reliability
- **Error Handling:** Standard HTTP 401/403/429 handling with single-flight proactive refresh ahead of expiry.

### 10. Security
- **Secret Isolation:** Device codes are kept strictly in memory (Rule R-58). Client secrets and refresh tokens are encrypted at rest with AES-256-GCM.
