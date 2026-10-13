# Provider Dossier: Cline & ClinePass (`cline`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, WorkOS SSO Platform / Cline Bot

---

### 1. Identity
- **Provider ID:** `cline` (and `clinepass`)
- **Display Name:** Cline & ClinePass (WorkOS)
- **Official Docs:** `https://cline.bot`
- **Base URL:** `https://api.cline.bot/v1`

### 2. Allowed Use
- **Terms Review:** Dual-connection model supporting both direct API key entry and WorkOS OAuth sign-in. Multiple connection keys rotated automatically.

### 3. Connection Methods
- **Supported Methods:** `authorization_code_pkce`, `api_key`
- **Selected Method for OAuth:** WorkOS OAuth authorization with PKCE.

### 4. Protocol
- **Authorization Endpoint:** `https://api.workos.com/sso/authorize`
- **Token Endpoint:** `https://api.workos.com/sso/token`
- **Scopes:** `sso`
- **Allowed Hosts:** `api.workos.com`, `api.cline.bot`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** WorkOS Access Token / Cline API Key
- **Lifecycle Type:** `refresh_token` (for WorkOS) / `manual_reauthorization` (for API Key)
- **Rotation Behavior:** Tokens refreshed prior to expiration.

### 6. Account Identity
- **Subject:** Cline User ID / WorkOS Account ID
- **Masking:** Masked email display (`c***e@cline.bot`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://api.cline.bot/v1`
- **Protocol:** `openai_chat_completions`
- **Suggested Models:** `claude-3-7-sonnet`, `deepseek-v3`, `gpt-4o`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE).

### 9. Reliability
- **Error Handling:** Standard HTTP 401/403/429 handling with fallback and cooldown.

### 10. Security
- **Secret Isolation:** Encryption at rest with AES-256-GCM.
