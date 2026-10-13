# Provider Dossier: Amazon Q Developer (`amazon-q`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, AWS SSO OIDC Builder ID / IAM Identity Center

---

### 1. Identity
- **Provider ID:** `amazon-q`
- **Display Name:** Amazon Q Developer
- **Official Docs:** `https://aws.amazon.com/q/`
- **Base URL:** `https://api.q.us-east-1.amazonaws.com`

### 2. Allowed Use
- **Terms Review:** AWS developer authorization using AWS Builder ID or IAM Identity Center credentials. Isolated per-connection client registrations to prevent cross-revocation.

### 3. Connection Methods
- **Supported Methods:** `custom_device_code`, `device_code_rfc8628`
- **Selected Method for OAuth:** AWS SSO/OIDC device flow with region preservation.

### 4. Protocol
- **Device Code Initiation:** `POST https://oidc.{region}.amazonaws.com/v1/device_authorization`
- **Polling Endpoint:** `POST https://oidc.{region}.amazonaws.com/v1/token`
- **Region Validation:** Strict regex validation (`/^[a-z]{2}-[a-z]+-\d{1,2}$/`) to prevent SSRF vulnerabilities.
- **Allowed Hosts:** `*.amazonaws.com`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** AWS Bearer token + Refresh token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Refresh tokens rotate on refresh calls. Refresher stores regional client registration and profile ARN.

### 6. Account Identity
- **Subject:** AWS IAM Identity Center User ID or Builder ID
- **Masking:** Masked email display (`a***q@aws.com`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://api.q.us-east-1.amazonaws.com`
- **Protocol:** `openai_chat_completions`
- **Suggested Models:** `amazon-q-developer`, `claude-3-7-sonnet`, `claude-3-5-sonnet`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE).

### 9. Reliability
- **Error Handling:** Standard HTTP 401/403/429 handling with single-flight proactive refresh ahead of expiry.

### 10. Security
- **Secret Isolation:** Device codes are kept strictly in memory. Credentials encrypted with AES-256-GCM.
