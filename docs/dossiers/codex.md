# Provider Dossier: OpenAI Codex (`codex`)

**Revision:** 2026-10-12  
**Status:** `ready` / `auth_implemented`  
**Reference:** OmniRoute `release/v3.8.52`, OpenAI OAuth / Codex App Server

---

### 1. Identity
- **Provider ID:** `codex`
- **Display Name:** OpenAI Codex (OAuth)
- **Official Docs:** `https://platform.openai.com`
- **Base URL:** `https://api.openai.com/v1`

### 2. Allowed Use
- **Terms Review:** OpenAI OAuth authorization flow with PKCE browser flow.

### 3. Connection Methods
- **Supported Methods:** `authorization_code_pkce`
- **Selected Method for OAuth:** Authorization Code with PKCE (RFC 7636).

### 4. Protocol
- **Authorization Endpoint:** `https://auth.openai.com/oauth/authorize`
- **Token Endpoint:** `https://auth.openai.com/oauth/token`
- **Scopes:** `openid`, `model.request`
- **Allowed Hosts:** `auth.openai.com`, `api.openai.com`, `localhost`, `127.0.0.1`

### 5. Credential Lifecycle
- **Token Type:** Bearer JWT + Refresh token
- **Lifecycle Type:** `refresh_token`
- **Rotation Behavior:** Upstream rotates tokens on refresh. Persisted before CAS revision update.

### 6. Account Identity
- **Subject:** OpenAI User ID
- **Masking:** Masked email display (`o***i@openai.com`)
- **Subject Hash:** `oauth_subject_hash` enforced for reconnect protection.

### 7. Inference
- **Base URL:** `https://api.openai.com/v1`
- **Protocol:** `openai_chat_completions`
- **Suggested Models:** `gpt-4o`, `o1`, `o3-mini`, `gpt-4-turbo`

### 8. Streaming
- **Framing:** Server-Sent Events (SSE).

### 9. Reliability
- **Error Handling:** Standard HTTP 401/403/429 handling with single-flight proactive refresh ahead of expiry.

### 10. Security
- **Secret Isolation:** State parameters with 10-minute TTL, encrypted at rest with AES-256-GCM.
